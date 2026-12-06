 (ns tapalakbot.result-store
   "Bounded, expiring state for listing drill-down and deterministic pagination."
   (:require [clojure.string :as str]
             [clojure.tools.logging :as log]
             [tapalakbot.result-order :as result-order]
             [tapalakbot.render :as render]))

(def candidate-pool-limit 200)
(def ^:private ad-cache-ttl-ms (* 2 60 60 1000))
(def ^:private result-pool-ttl-ms (* 30 60 1000))

(def ad-cache
  "Owner-scoped drill-down and search state with independent expiries."
  (atom {}))

(def result-pools
  "Opaque cursor ID to an immutable ranked candidate pool and current offset."
  (atom {}))

 (defn cache-ads!
   "Replace a conversation's drill-down cache with the latest ordered view."
   [owner-id cards]
   (when (and owner-id (seq cards))
     (let [indexed (into {}
                         (map-indexed (fn [index card]
                                        [(inc index)
                                         (assoc card :result-index (inc index))])
                                      cards))]
       (swap! ad-cache update owner-id assoc
              :created-at (System/currentTimeMillis) :cards indexed)
       (log/info :ad-cache-update :owner owner-id :count (count indexed))
       {:start 1 :count (count indexed)})))

(defn clear-numbered-ads!
  "Invalidate displayed numbers without removing search evidence or its expiry."
  [owner-id]
  (swap! ad-cache
         (fn [cache]
           (if (contains? cache owner-id)
             (update cache owner-id dissoc :cards :created-at)
             cache))))

(defn get-ad
  "Return a cached card by user ID and numeric index, evicting stale drill-down state."
  [user-id index]
  (when-let [{:keys [created-at cards]} (get @ad-cache user-id)]
    (cond
      (nil? created-at) nil
      (<= (- (System/currentTimeMillis) created-at) ad-cache-ttl-ms)
      (get cards index)
      :else
      (do
        (swap! ad-cache
               (fn [cache]
                 (if-let [state (get cache user-id)]
                   (let [remaining (dissoc state :created-at :cards)]
                     (if (seq remaining)
                       (assoc cache user-id remaining)
                       (dissoc cache user-id)))
                   cache)))
        nil))))

(defn cache-search!
  "Retain the owned source candidates for photo follow-ups, not just admitted cards."
  [owner-id task-id result]
  (when owner-id
    (swap! ad-cache update owner-id
           (fn [state]
             (cond-> (assoc state :search-task-id task-id :search-result result
                            :search-created-at (or (:cache-created-at result)
                                                   (System/currentTimeMillis)))
               (empty? (:cards result)) (assoc :cards {}))))))

(defn cached-search
  "Return only this task's unexpired search; re-analysis cannot renew its lifetime."
  [owner-id task-id]
  (let [{:keys [search-task-id search-result search-created-at]} (get @ad-cache owner-id)]
    (when (and task-id (= task-id search-task-id) search-created-at
               (<= (- (System/currentTimeMillis) search-created-at) result-pool-ttl-ms))
      (assoc search-result :cache-created-at search-created-at))))

 (defn- fresh-cursor-id []
   (subs (str/replace (str (random-uuid)) "-" "") 0 10))

 (defn- purge-expired [pools now]
   (into {}
         (remove (fn [[_ state]]
                   (> (- now (:created-at state)) result-pool-ttl-ms)))
         pools))

 (defn- owner-pools [pools user-id]
   (remove (fn [[_ state]] (= user-id (:user-id state))) pools))

 (defn cache-result-pool!
   "Atomically replace the owner's cached complete pool with its first view.
    A cursor is retained even when the pool fits on one page so sort controls
    can create another view without a new search."
   ([user-id query cards shown-count]
    (cache-result-pool! user-id query cards shown-count {}))
   ([user-id query cards shown-count context]
    (let [cards (vec cards)]
      (when (seq cards)
        (let [now (System/currentTimeMillis)
              cursor-id (fresh-cursor-id)
              page-end (min (count cards) (max 0 (int shown-count)))
              indexed (mapv (fn [index card]
                              (assoc card :result-index (inc index)))
                            (range (count cards)) cards)
              state {:user-id user-id
                     :query query
                     :source-pool indexed
                     :cards indexed
                     :offset page-end
                     :context context
                     :start 0
                     :history []
                     :sort-mode (:sort-mode context)
                     :created-at (or (:cache-created-at context) now)}]
          (swap! result-pools
                 (fn [pools]
                   (assoc (purge-expired (owner-pools pools user-id) now)
                          cursor-id state)))
          cursor-id)))))

(defn bind-result-message!
  "Bind controls to the exact confirmed Telegram message and representation."
  [owner-id cursor-id message-id representation]
  (when (and message-id (#{:rich :legacy} representation))
    (swap! result-pools
           (fn [pools]
             (if (= owner-id (get-in pools [cursor-id :user-id]))
               (update pools cursor-id assoc :message-id message-id :representation representation)
               pools)))))

(defn reconcile-result-view!
  "A callback from an uncertain proposed cursor proves that view was displayed."
  [owner-id cursor-id message-id]
  (loop []
    (let [pools @result-pools
          now (System/currentTimeMillis)
          entry (some (fn [[id state]]
                        (when (and (= owner-id (:user-id state))
                                   (= message-id (:message-id state))
                                   (some? message-id)
                                   (not (:reservation state))
                                   (<= (- now (:created-at state)) result-pool-ttl-ms)
                                   (= cursor-id (get-in state [:uncertain :cursor-id])))
                          [id (:uncertain state)]))
                      pools)]
      (when entry
        (let [[old-id page] entry
              updated (assoc (dissoc pools old-id) cursor-id (:next-state page))]
          (if (compare-and-set! result-pools pools updated)
            page
            (recur)))))))

(defn prepare-result-view!
  "Reserve a single owned callback without changing the delivered view."
  [owner-id cursor-id message-id action]
  (loop []
    (let [pools @result-pools
          state (get pools cursor-id)
          now (System/currentTimeMillis)
          mode (:sort action)
          menu-action? (#{:sort-menu :sort-close} action)]
      (if (or (nil? state) (nil? message-id)
              (not= owner-id (:user-id state))
              (not= message-id (:message-id state))
              (:reservation state)
              (> (- now (:created-at state)) result-pool-ttl-ms)
              (and (:uncertain state) (not= action (get-in state [:uncertain :action])))
              (and mode (not (contains? result-order/supported-modes mode)))
              (and (= action :back) (empty? (:history state)))
              (and (= action :next) (>= (:offset state) (count (:cards state)))))
        nil
        (let [ordered (if mode
                        (mapv (fn [index card] (assoc card :result-index (inc index)))
                              (range) (result-order/order-cards (:source-pool state) mode))
                        (:cards state))
              start (cond menu-action? (:start state)
                          mode 0 (= action :back) (first (peek (:history state)))
                          :else (:offset state))
              sort-mode (or mode (:sort-mode state))
              context (assoc (:context state) :cards ordered :sort-mode sort-mode
                             :sort-menu? (= action :sort-menu))
              end (cond menu-action? (:offset state)
                        (= action :back) (second (peek (:history state)))
                        :else (+ start (count (render/result-page
                                               (subvec ordered start)
                                               (assoc context :pool-count (count ordered))))))
              history (cond menu-action? (:history state)
                            mode [] (= action :back) (pop (:history state))
                            :else (conj (:history state) [(:start state) (:offset state)]))
              next-id (or (get-in state [:uncertain :cursor-id]) (fresh-cursor-id))
              token (random-uuid)
              next-state (-> state
                             (dissoc :uncertain)
                             (assoc :cards ordered :start start :offset end
                                    :history history :sort-mode sort-mode :context context))
              page {:cursor-id next-id :token token :previous-cursor cursor-id :action action
                    :next-state next-state :pool ordered :cards (subvec ordered start end)
                    :context context :sort-mode sort-mode :total (count ordered)
                    :start (inc start) :end end :has-more (< end (count ordered))
                    :has-back (boolean (seq history)) :representation (:representation state)}
              reserved (assoc-in pools [cursor-id :reservation] token)]
          (if (compare-and-set! result-pools pools reserved) page (recur)))))))

(defn finish-result-view!
  "Commit a confirmed edit; retain one proposed view when the outcome is unknown."
  [{:keys [previous-cursor cursor-id token next-state] :as page} outcome]
  (loop []
    (let [pools @result-pools]
      (if (not= token (get-in pools [previous-cursor :reservation]))
        false
        (let [updated (cond
                        (= true outcome)
                        (assoc (dissoc pools previous-cursor) cursor-id next-state)

                        (= :unknown outcome)
                        (update pools previous-cursor
                                #(-> % (dissoc :reservation) (assoc :uncertain page)))

                        :else
                        (update pools previous-cursor dissoc :reservation))]
          (if (compare-and-set! result-pools pools updated)
            (= true outcome)
            (recur)))))))

