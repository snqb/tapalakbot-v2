(ns tapalakbot.budget-fx
  "Official NBKR daily quotes for comparing a foreign budget to a known KGS price.
   Never rewrites a seller's price or estimates a missing amount."
  (:require [clojure.string :as str]
            [clojure.xml :as xml]
            [clojure.tools.logging :as log])
  (:import [java.io ByteArrayInputStream]
           [java.net URI]
           [java.net.http HttpClient HttpRequest HttpResponse$BodyHandlers]
           [java.time Duration LocalDate ZoneId]
           [java.time.format DateTimeFormatter ResolverStyle]))

(def ^:private feed-url "https://www.nbkr.kg/XML/daily.xml")
(def ^:private bishkek (ZoneId/of "Asia/Bishkek"))
(def ^:private date-format
  (.withResolverStyle (DateTimeFormatter/ofPattern "dd.MM.uuuu") ResolverStyle/STRICT))
(defonce ^:private client
  (delay (-> (HttpClient/newBuilder) (.connectTimeout (Duration/ofSeconds 2)) .build)))
(defonce ^:private cache (atom nil))

(defn- field [node tag]
  (some #(when (= tag (:tag %)) (first (:content %))) (:content node)))

(defn- parse-feed [bytes ^LocalDate today]
  (let [root (xml/parse (ByteArrayInputStream. bytes))
        date (LocalDate/parse (get-in root [:attrs :Date]) date-format)]
    ;; Weekends/holidays keep the last published quotation; never use a future or stale feed.
    (when (and (= :CurrencyRates (:tag root))
               (not (.isAfter date today)) (not (.isBefore date (.minusDays today 7))))
      {:as-of (str date)
       :rates (into {} (keep (fn [node]
                               (when (= :Currency (:tag node))
                                 (let [code (get-in node [:attrs :ISOCode])
                                       nominal (bigdec (field node :Nominal))
                                       value (bigdec (str/replace (field node :Value) "," "."))]
                                   (when (and (pos? nominal) (pos? value))
                                     [code (/ value nominal)]))))) (:content root))})))

(defn- fetch-quotes [today]
  (let [request (-> (HttpRequest/newBuilder (URI/create feed-url))
                    (.timeout (Duration/ofSeconds 3)) .GET .build)
        response (.send ^HttpClient @client request (HttpResponse$BodyHandlers/ofByteArray))]
    (when (= 200 (.statusCode response)) (parse-feed (.body response) today))))

(defn- quotes []
  (let [today (LocalDate/now bishkek)]
    (locking cache
      (let [now (System/currentTimeMillis)
            {:keys [day until value]} @cache]
        (if (and (= day today) (< now until)) value
          (let [fresh (try (fetch-quotes today)
                           (catch InterruptedException e (throw e))
                           (catch Exception e (log/warn :nbkr-rates-unavailable :reason (.getSimpleName (class e))) nil))]
            (reset! cache {:day today :until (+ now (if fresh 3600000 300000)) :value fresh})
            fresh))))))

(defn kgs-bounds
  "Exact KGS equivalents for a foreign budget at the published daily rate, or nil."
  [currency lo hi]
  (let [{:keys [rates as-of]} (quotes)]
    (when-let [rate (get rates currency)]
      {:price-min (when lo (* rate lo)) :price-max (when hi (* rate hi))
       :as-of as-of :currency currency :kgs-per-unit rate})))
