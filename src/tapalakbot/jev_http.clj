(ns tapalakbot.jev-http
  "One HTTP/1.1 connection pool for selector batches. Authorization and timeout
   belong to the individual request, never to the shared client."
  (:require [cheshire.core :as json])
  (:import [java.net URI]
           [java.net.http HttpClient HttpClient$Version HttpRequest HttpRequest$BodyPublishers
            HttpResponse$BodyHandlers]
           [java.time Duration]))

(defonce ^:private ^HttpClient client
  (-> (HttpClient/newBuilder) (.version HttpClient$Version/HTTP_1_1) .build))

(defn post [url body api-key correlation timeout-ms]
  (let [request (-> (HttpRequest/newBuilder (URI/create url))
                    (.timeout (Duration/ofMillis timeout-ms))
                    (.header "Authorization" (str "Bearer " api-key))
                    (.header "Content-Type" "application/json")
                    (.header "X-Correlation-Id" correlation)
                    (.POST (HttpRequest$BodyPublishers/ofString body)) .build)
        response (.send client request (HttpResponse$BodyHandlers/ofString))]
    (when-not (<= 200 (.statusCode response) 299)
      (throw (ex-info "Jev HTTP request failed" {:status (.statusCode response)})))
    (json/parse-string (.body response))))
