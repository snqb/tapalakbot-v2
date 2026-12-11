(ns tapalakbot.alert-draft
  "An ephemeral alert editor per chat/sender/topic. Each keyboard revision is
   consumed atomically; only its current owner can claim a spec for saving."
  (:require [clojure.string :as str]))

(defonce ^:private drafts (atom {}))
(def ^:private ttl-ms (* 30 60 1000))
(def ^:private capacity 512)

(defn- now [] (System/currentTimeMillis))

(defn- revision [draft]
  (assoc draft :token (str (random-uuid)) :expires (+ (now) ttl-ms)))

(defn open! [owner-id spec]
  (let [draft (revision {:spec spec :step :review})
        time (now)]
    (swap! drafts
           (fn [all]
             (let [fresh (into {} (filter (fn [[_ v]] (> (:expires v) time))) all)
                   fresh (if (and (not (contains? fresh owner-id)) (>= (count fresh) capacity))
                           (dissoc fresh (key (apply min-key (comp :expires val) fresh))) fresh)]
               (assoc fresh owner-id draft))))
    draft))

(defn clear! [owner-id] (swap! drafts dissoc owner-id) nil)

(defn current [owner-id]
  (let [draft (get @drafts owner-id)]
    (when (and draft (> (:expires draft) (now))) draft)))

(defn change!
  "Apply f once to the exact revision. Returning nil from f closes it. On a
   successful close return the consumed draft; stale/foreign revisions return nil."
  [owner-id token f]
  (loop []
    (let [all @drafts draft (get all owner-id)]
      (when (and draft (= token (:token draft)) (> (:expires draft) (now)))
        (let [updated (some-> (f draft) revision)
              next-state (if updated (assoc all owner-id updated) (dissoc all owner-id))]
          (if (compare-and-set! drafts all next-state) (or updated draft) (recur)))))))

(defn- amount [text]
  (when text (parse-long (str/replace text #"\s" ""))))

(defn- bounds [lo hi]
  (let [minimum (amount lo) maximum (amount hi)]
    (when (and (or (nil? lo) minimum) (or (nil? hi) maximum)
               (or (nil? minimum) (nil? maximum) (<= minimum maximum)))
      {:price-min minimum :price-max maximum})))

(defn input
  "Parse only the field the user explicitly opened. This is not an intent router."
  [step text]
  (let [s (-> text str/trim str/lower-case (str/replace #"[\u00a0\u202f]" " "))]
    (case step
      :hours (when-let [hours (parse-long s)]
               (when (<= 1 hours 720) {:notify-interval hours}))
      :budget (let [usd? (boolean (re-find #"(?:\$|usd|доллар(?:ов|а)?)" s))
                    kgs? (boolean (re-find #"(?:kgs|сом(?:ов|а)?)" s))
                    currency (cond usd? "USD" kgs? "KGS")
                    s (-> s
                          (str/replace #"(?:\$|usd|доллар(?:ов|а)?|kgs|сом(?:ов|а)?)" "")
                          str/trim)
                    result (cond
                             (= s "без ограничений") (bounds nil nil)
                             (re-matches #"(?:до\s+)?\d[\d ]*" s)
                             (bounds nil (str/replace s #"^до\s+" ""))
                             (re-matches #"от\s+\d[\d ]*" s)
                             (bounds (str/replace s #"^от\s+" "") nil)
                             :else (when-let [[_ lo hi] (re-matches #"(?:от\s+)?(\d[\d ]*)\s*(?:[-–—]|до)\s*(\d[\d ]*)" s)]
                                     (bounds lo hi)))]
                (when-not (and usd? kgs?)
                  (cond-> result (and result currency) (assoc :budget-currency currency))))
      nil)))
