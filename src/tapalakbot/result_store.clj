 (ns tapalakbot.result-store
   "Bounded, expiring state for listing drill-down and owned result views."
   (:require [clojure.string :as str]
             [clojure.tools.logging :as log]
             [tapalakbot.result-order :as result-order]
             [tapalakbot.result-pages :as pages]))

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

(defn cache-result-groups!
  "Atomically replace an owner's groups with independently owned cursors."
  [user-id query groups context]
  (let [now (System/currentTimeMillis)
        entries (loop [remaining (seq groups) start 1 result []]
                  (if-let [{:keys [result-group cards]} (first remaining)]
                    (if (seq cards)
                      (let [cards (mapv #(assoc %2 :result-index (+ start %1)) (range) cards)
                            group-context (assoc context :result-group result-group
                                                 :group-start start :pool-count (count cards))
                            cursor-id (fresh-cursor-id)
                            state {:user-id user-id :query query :source-pool cards :cards cards
                                   :documents {} :delivering? true :context group-context
                                   :sort-mode (:sort-mode context)
                                   :created-at (or (:cache-created-at context) now)}]
                        (recur (next remaining) (+ start (count cards))
                               (conj result {:cursor-id cursor-id :cards cards
                                             :context group-context :state state})))
                      (recur (next remaining) start result))
                    result))]
    (swap! result-pools
           (fn [pools]
             (reduce (fn [pools {:keys [cursor-id state]}] (assoc pools cursor-id state))
                     (purge-expired (owner-pools pools user-id) now) entries)))
    (mapv #(dissoc % :state) entries)))

(defn bind-result-message!
  "Bind the actual confirmed page, including the representation and content sent."
  ([owner-id cursor-id message-id representation]
   (bind-result-message! owner-id cursor-id message-id representation
                         (get-in @result-pools [cursor-id :cards])))
  ([owner-id cursor-id message-id representation cards]
   (bind-result-message! owner-id cursor-id message-id representation cards nil))
  ([owner-id cursor-id message-id representation cards content]
   (when (and message-id (#{:rich :legacy} representation))
     (swap! result-pools
            (fn [pools]
              (if (= owner-id (get-in pools [cursor-id :user-id]))
                (assoc-in pools [cursor-id :documents message-id]
                          {:representation representation :cards (vec cards)
                           :content content :offset 0 :next-offset (count cards) :history []})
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

(defn confirmed-result-cards
  "Return confirmed visible rows from all current groups owned by the conversation."
  [owner-id]
  (let [now (System/currentTimeMillis)]
    (->> @result-pools
         vals
         (filter #(and (= owner-id (:user-id %))
                       (<= (- now (:created-at %)) result-pool-ttl-ms)
                       (not (and (:uncertain %) (not (#{:sort-menu :sort-close}
                                                       (get-in % [:uncertain :action])))))))
         (mapcat (comp vals :documents))
         (mapcat :cards)
         (sort-by :result-index)
         vec)))

(defn prepare-result-view!
  "Reserve one owned page, sort, or menu edit without changing the visible view."
  [owner-id cursor-id message-id action]
  (loop []
    (let [pools @result-pools
          state (get pools cursor-id)
          document (get-in state [:documents message-id])
          now (System/currentTimeMillis)
          mode (:sort action)
          menu-action? (#{:sort-menu :sort-close} action)
          history (:history document)]
      (if (or (nil? state) (nil? document)
              (not= owner-id (:user-id state))
              (:reservation state) (:delivering? state)
              (> (- now (:created-at state)) result-pool-ttl-ms)
              (and (:uncertain state) (not= action (get-in state [:uncertain :action])))
              (not (or menu-action? (contains? result-order/supported-modes mode)
                       (and (= action :next) (< (:next-offset document) (count (:cards state))))
                       (and (= action :back) (seq history)))))
        nil
        (let [start (get-in state [:context :group-start])
              ordered (if mode
                        (mapv #(assoc %2 :result-index (+ start %1))
                              (range) (result-order/order-cards (:source-pool state) mode))
                        (:cards state))
              sort-mode (or mode (:sort-mode state))
              context (assoc (:context state) :sort-mode sort-mode :sort-menu? (= action :sort-menu))
              representation (:representation document)
              previous (dissoc document :history)
              page (cond
                     menu-action? document
                     (= action :back) (assoc (peek history) :history (pop history))
                     :else (let [offset (if (= action :next) (:next-offset document) 0)
                                 planned (pages/page ordered representation context offset)]
                             (assoc planned :history (if (= action :next)
                                                       (conj history previous) []))))
              context (assoc context :has-next? (< (:next-offset page) (count ordered))
                             :has-back? (boolean (seq (:history page))))
              next-id (or (get-in state [:uncertain :cursor-id]) (fresh-cursor-id))
              token (random-uuid)
              next-state (-> state (dissoc :uncertain :reservation)
                             (assoc :cards ordered :sort-mode sort-mode :context context)
                             (assoc-in [:documents message-id] page))
              view {:cursor-id next-id :token token :previous-cursor cursor-id :action action
                    :next-state next-state :pool ordered :cards (:cards page)
                    :content (:content page) :context context :sort-mode sort-mode
                    :total (count ordered) :representation representation}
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

