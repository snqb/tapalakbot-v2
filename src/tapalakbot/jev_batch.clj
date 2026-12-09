(ns tapalakbot.jev-batch
  "Pack complete System One JSON members once, in source order. Limits apply to
   the outgoing body, not an estimate of the unescaped listing text."
  (:require [cheshire.core :as json]))

(def ^:private max-chars 30000)
(def ^:private middle "]},\"questions\":{")
(def ^:private suffix "}}")

(defn- encode-item [idx card questions]
  (let [listing (json/generate-string (assoc card :index idx))
        members (reduce-kv (fn [m k v]
                             (assoc m k (str (json/generate-string k) ":" (json/generate-string v))))
                           {} questions)]
    {:listing listing :questions members
     :chars (+ (count listing) (dec (count members)) (reduce + (map count (vals members))))}))

(defn- append-members! [^StringBuilder b members]
  (loop [[x & more] (seq members)]
    (when x
      (.append b ^String x)
      (when more (.append b \,) (recur more)))))

(defn- finish [prefix items size]
  (let [questions (reduce into {} (map :questions items))
        b (StringBuilder. (int size))]
    (.append b ^String prefix)
    (append-members! b (map :listing items))
    (.append b ^String middle)
    (append-members! b (vals questions))
    (.append b ^String suffix)
    {:body (.toString b) :requested (vec (keys questions)) :batch-size (count items)}))

(defn plan [model query cards questions-for batch-limit]
  (let [prefix (str "{\"model\":" (json/generate-string model)
                    ",\"state\":{\"query\":" (json/generate-string query) ",\"listings\":[")
        empty-size (+ (count prefix) (count middle) (count suffix))]
    (loop [remaining (seq cards) idx 0 items [] size empty-size batches []]
      (if-let [[card & more] remaining]
        (let [{:keys [chars] :as item} (encode-item idx card (questions-for query idx))
              single-size (+ empty-size chars)
              ;; Each additional item introduces one listing comma and one question comma.
              joined-size (if (seq items) (+ size 2 chars) single-size)]
          (when (> single-size max-chars)
            (throw (ex-info "A single listing exceeds Jev context limit"
                            {:type :selection-unavailable :card-id (:id card) :context-chars single-size})))
          (if (or (= batch-limit (count items)) (> joined-size max-chars))
            (recur more (inc idx) [item] single-size (conj batches (finish prefix items size)))
            (recur more (inc idx) (conj items item) joined-size batches)))
        (cond-> batches (seq items) (conj (finish prefix items size)))))))
