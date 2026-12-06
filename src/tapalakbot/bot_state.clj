(ns tapalakbot.bot-state
  "Expiring user preferences, conversation serialization, and callback state.")

(def ^:private state-ttl-ms (* 24 60 60 1000))
(def ^:private track-query-ttl-ms (* 2 60 60 1000))

(def user-state
  "User ID to mutable preferences used by Telegram transport."
  (atom {}))

(def conversation-state
  "Conversation ID to its single-flight lock and newest pending update."
  (atom {}))

(def pending-track-queries
  "Opaque callback ID to immutable tracking-query ownership."
  (atom {}))



(defn- expired?
  [now created-at ttl-ms]
  (or (nil? created-at) (> (- now created-at) ttl-ms)))

(defn get-user-state
  [user-id]
  (let [now (System/currentTimeMillis)]
    (swap! user-state
           (fn [states]
             (into {}
                   (remove (fn [[_ {:keys [last-seen]}]]
                             (expired? now (some-> last-seen deref) state-ttl-ms)))
                   states)))
    (let [state (or (get @user-state user-id)
                    (let [fresh {:last-seen (atom now)
                                 :city-id (atom nil)}]
                      (get (swap! user-state
                                  #(if (contains? % user-id)
                                     %
                                     (assoc % user-id fresh)))
                           user-id)))]
      (reset! (:last-seen state) now)
      state)))

(defn conversation-id
  "Return a stable chat/user/topic key, retaining the legacy private-root key."
  [{:keys [chat-id user-id thread-id]}]
  (cond
    thread-id (str "tg-" user-id ":" chat-id ":" thread-id)
    (= chat-id user-id) (str "tg-" user-id)
    :else (str "tg-" user-id ":" chat-id)))

(defn- get-conversation-state
  [id]
  (let [now (System/currentTimeMillis)]
    (swap! conversation-state
           (fn [states]
             (into {}
                   (remove (fn [[_ {:keys [lock pending last-seen]}]]
                             (and (= :idle @lock)
                                  (nil? @pending)
                                  (expired? now @last-seen state-ttl-ms))))
                   states)))
    (or (get @conversation-state id)
        (let [fresh {:lock (atom :idle)
                     :pending (atom nil)
                     :last-seen (atom now)}]
          (get (swap! conversation-state
                      #(if (contains? % id) % (assoc % id fresh)))
               id)))))

(defn try-acquire!
  [id]
  (let [{:keys [lock last-seen]} (get-conversation-state id)]
    (reset! last-seen (System/currentTimeMillis))
    (compare-and-set! lock :idle :busy)))

(defn release!
  [id]
  (reset! (:lock (get-conversation-state id)) :idle))

(defn store-pending!
  [id message]
  (reset! (:pending (get-conversation-state id)) message))

(defn take-pending!
  [id]
  (let [pending (:pending (get-conversation-state id))]
    (loop []
      (let [current @pending]
        (if (compare-and-set! pending current nil)
          current
          (recur))))))

(defn cache-track-query!
  "Cache a canonical search request owned by one immutable conversation."
  [owner-id request]
  (let [now (System/currentTimeMillis)
        callback-id (str (random-uuid))]
    (swap! pending-track-queries
           (fn [queries]
             (let [fresh (into {}
                               (remove (fn [[_ {:keys [created-at]}]]
                                         (expired? now created-at track-query-ttl-ms)))
                               queries)
                   retained (if (< (count fresh) 512)
                              fresh
                              (into {} (take-last 511 (sort-by (comp :created-at val) fresh))))]
               (assoc retained callback-id {:owner-id owner-id
                                            :request request
                                            :created-at now}))))
    callback-id))

(defn track-query
  "Read a fresh owned search without consuming its reusable alert opener."
  [owner-id callback-id]
  (let [{owner :owner-id request :request created-at :created-at :as entry}
        (get @pending-track-queries callback-id)
        fresh? (and created-at
                    (not (expired? (System/currentTimeMillis)
                                   created-at
                                   track-query-ttl-ms)))]
    (when (and entry (= owner owner-id) fresh?)
      request)))

