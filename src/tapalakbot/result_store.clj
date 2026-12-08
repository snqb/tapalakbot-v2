 (ns tapalakbot.result-store
   "Bounded, expiring state for listing drill-down and owned result views."
   (:require [clojure.string :as str]
             [clojure.tools.logging :as log]
             [tapalakbot.result-order :as result-order]))

(def candidate-pool-limit 200)
(def ^:private ad-cache-ttl-ms (* 2 60 60 1000))
(def ^:private result-pool-ttl-ms (* 30 60 1000))

(def ad-cache
  "Owner-scoped drill-down and search state with independent expiries."
  (atom {}))

(def result-pools
  "Opaque cursor ID to an immutable candidate pool and confirmed documents."
  (atom {}))

 (defn cache-ads!
   "Replace a conversation's drill-down cache with the latest ordered view."
   [owner-id cards]
   (when (and owner-id (seq cards))
     (let [indexed (into {}
                         (map-indexed (fn [index card]
                                        (let [number (or (:result-index card) (inc index))]
                                          [number (assoc card :result-index number)]))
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
  "Replace the owner's result pool; documents are bound only after confirmation."
  [user-id query cards context]
  (let [cards (mapv #(assoc %2 :result-index (inc %1)) (range) cards)]
     (when (seq cards)
       (let [now (System/currentTimeMillis)
             cursor-id (fresh-cursor-id)
             state {:user-id user-id :query query :source-pool cards :cards cards
                    :documents {} :delivering? true :context context :sort-mode (:sort-mode context)
                    :created-at (or (:cache-created-at context) now)}]
         (swap! result-pools
                #(assoc (purge-expired (owner-pools % user-id) now) cursor-id state))
         cursor-id))))

(defn bind-result-message!
  "Bind an independently confirmed physical document to its owner."
  ([owner-id cursor-id message-id representation]
   (bind-result-message! owner-id cursor-id message-id representation
                         (get-in @result-pools [cursor-id :cards])))
  ([owner-id cursor-id message-id representation cards]
   (when (and message-id (#{:rich :legacy} representation))
     (swap! result-pools
            (fn [pools]
              (if (= owner-id (get-in pools [cursor-id :user-id]))
                (assoc-in pools [cursor-id :documents message-id]
                          {:representation representation :cards (vec cards)})
                pools))))))

(defn complete-result-delivery!
  "Release callback controls after this group's last send attempt."
  [owner-id cursor-id]
  (swap! result-pools
         (fn [pools]
           (if (= owner-id (get-in pools [cursor-id :user-id]))
             (assoc-in pools [cursor-id :delivering?] false)
             pools))))

(defn reconcile-result-view!
  "A callback from an uncertain proposed cursor proves that edit was displayed."
  [owner-id cursor-id message-id]
  (loop []
    (let [pools @result-pools
          now (System/currentTimeMillis)
          entry (some (fn [[id state]]
                        (when (and (= owner-id (:user-id state))
                                   (contains? (:documents state) message-id)
                                   (not (:reservation state))
                                   (<= (- now (:created-at state)) result-pool-ttl-ms)
                                   (= cursor-id (get-in state [:uncertain :cursor-id])))
                          [id (:uncertain state)]))
                      pools)]
      (when entry
        (let [[old-id view] entry
              updated (assoc (dissoc pools old-id) cursor-id (:next-state view))]
          (if (compare-and-set! result-pools pools updated) view (recur)))))))

(defn prepare-result-view!
  "Reserve an owned sort/menu edit; old pagination callbacks are always stale."
  [owner-id cursor-id message-id action]
  (loop []
    (let [pools @result-pools
          state (get pools cursor-id)
          document (get-in state [:documents message-id])
          now (System/currentTimeMillis)
          mode (:sort action)
          menu-action? (#{:sort-menu :sort-close} action)]
      (if (or (nil? state) (nil? document)
              (not= owner-id (:user-id state))
              (:reservation state) (:delivering? state)
              (> (- now (:created-at state)) result-pool-ttl-ms)
              (and (:uncertain state) (not= action (get-in state [:uncertain :action])))
              (not (or menu-action? (contains? result-order/supported-modes mode))))
        nil
        (let [ordered (if mode
                        (mapv #(assoc %2 :result-index (inc %1))
                              (range) (result-order/order-cards (:source-pool state) mode))
                        (:cards state))
              multi? (and mode (or (> (count (:documents state)) 1)
                                   (< (count (:cards document)) (count ordered))))
              cards (if mode ordered (:cards document))
              sort-mode (or mode (:sort-mode state))
              context (assoc (:context state) :cards ordered :sort-mode sort-mode
                             :sort-menu? (= action :sort-menu))
              next-id (or (get-in state [:uncertain :cursor-id]) (fresh-cursor-id))
              token (random-uuid)
              next-state (cond-> (-> state (dissoc :uncertain)
                                     (assoc :cards ordered :sort-mode sort-mode :context context))
                           multi? (assoc :documents {})
                           (and mode (not multi?))
                           (assoc-in [:documents message-id :cards] ordered))
              view {:cursor-id next-id :token token :previous-cursor cursor-id :action action
                    :next-state next-state :pool ordered :cards cards :multi? multi?
                    :context context :sort-mode sort-mode :total (count ordered)
                    :representation (:representation document)}
              reserved (assoc-in pools [cursor-id :reservation] token)]
          (if (compare-and-set! result-pools pools reserved) view (recur)))))))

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

