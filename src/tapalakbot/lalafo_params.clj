(ns tapalakbot.lalafo-params
  "Opt-in, bounded reads of Lalafo's public detail parameters."
  (:require [cheshire.core :as json])
  (:import [java.net URI]
           [java.net.http HttpClient HttpRequest HttpResponse$BodyHandlers]
           [java.time Duration]
           [java.util.concurrent Callable Executors TimeUnit]))

(def ^:private max-details 200)
(def ^:private concurrency 4)
(def ^:private batch-timeout-ms 9000)

(defonce ^:private client
  (delay (-> (HttpClient/newBuilder)
             (.connectTimeout (Duration/ofSeconds 4))
             (.build))))

(defn- parse-detail [body id]
  (let [data (json/parse-string body)
        params (get data "params")]
    (when (and (map? data) (= (str id) (str (get data "id")))
               (or (nil? params) (sequential? params)))
      {:params params})))

(defn- fetch-detail [client id]
  (when (re-matches #"[0-9]+" (str id))
    (try
      (let [url (str "https://lalafo.kg/api/search/v3/feed/details/" id "?fields=id%2Cparams")
            request (-> (HttpRequest/newBuilder (URI/create url))
                        (.timeout (Duration/ofSeconds 6))
                        (.header "User-Agent" "Mozilla/5.0")
                        (.header "Device" "pc")
                        (.header "Language" "ru_RU")
                        (.header "Country-Id" "12")
                        (.header "X-Cache-Bypass" "yes")
                        (.GET) (.build))
            response (.send client request (HttpResponse$BodyHandlers/ofString))]
        (when (= 200 (.statusCode response))
          (parse-detail (.body response) id)))
      (catch InterruptedException _
        (.interrupt (Thread/currentThread))
        nil)
      (catch Exception _ nil))))

(defn fetch-params
  "Read separate display-only params for caller-prioritized string IDs.
   Returns {:params-by-id {id original-params-or-nil}
            :failed-ids [id ...] :skipped-ids [id ...]}.
   Missing or empty params on a valid response are sparse data; failures are
   started reads that did not succeed, and skipped IDs were never started.
   Distinct IDs beyond 200 are skipped. At most four reads run concurrently;
   the entire batch has a nine-second deadline and no retries. Empty IDs or
   compare-by do no work. Results never mutate cards, evidence or caches."
  [ids compare-by]
  (if (or (empty? ids) (empty? compare-by))
    {:params-by-id {} :failed-ids [] :skipped-ids []}
    (let [ids (vec (distinct ids))
          selected (vec (take max-details ids))
          gate (Object.)
          state (atom {:closed? false :started #{}})
          executor (Executors/newFixedThreadPool concurrency)
          results (try
                    (let [tasks (mapv (fn [id]
                                        ^Callable
                                        (reify Callable
                                          (call [_]
                                            (when (locking gate
                                                    (when-not (:closed? @state)
                                                      (swap! state update :started conj id)
                                                      true))
                                              (fetch-detail @client id)))))
                                      selected)
                          jobs (.invokeAll executor tasks batch-timeout-ms TimeUnit/MILLISECONDS)]
                      (locking gate (swap! state assoc :closed? true))
                      (into {} (map (fn [id job]
                                      [id (when-not (.isCancelled job)
                                            (try (.get job)
                                                 (catch Exception _ nil)))])
                                    selected jobs)))
                    (finally
                      (locking gate (swap! state assoc :closed? true))
                      (.shutdownNow executor)
                      (.awaitTermination executor 1 TimeUnit/SECONDS)))
          started (:started @state)]
      {:params-by-id (reduce-kv (fn [m id result]
                                  (if result (assoc m id (:params result)) m))
                                {} results)
       :failed-ids (into [] (filter #(and (contains? started %)
                                          (not (get results %)))) selected)
       :skipped-ids (into [] (remove started) ids)})))
