(ns tapalakbot.jev-transport-test
  (:require [cheshire.core :as json]
            [clj-harness.infra :as infra]
            [clojure.test :refer [deftest is]]
            [tapalakbot.jev :as jev]
            [tapalakbot.jev-test :as fixture])
  (:import [com.sun.net.httpserver HttpHandler HttpServer]
           [java.net InetSocketAddress]))

(defn- serve [handler run]
  (let [server (HttpServer/create (InetSocketAddress. "127.0.0.1" 0) 0)]
    (.createContext server "/" (reify HttpHandler (handle [_ x] (handler x))))
    (.start server)
    (try (run (str "http://127.0.0.1:" (.getPort (.getAddress server))))
         (finally (.stop server 0)))))

(defn- respond [x status result]
  (let [body (.getBytes (json/generate-string result) "UTF-8")]
    (.sendResponseHeaders x status (alength body))
    (with-open [out (.getResponseBody x)] (.write out body))))

(deftest sequential-batches-reuse-the-socket-but-not-the-request-identity
  (let [events (atom [])
        cards (mapv #(assoc fixture/card :id % :price (+ 500 %) :url (str "https://example.test/" %))
                    (range 12))
        config infra/cfg]
    (serve
     (fn [x]
       (let [request (json/parse-string (slurp (.getRequestBody x)))
             indices (mapv #(get % "index") (get-in request ["state" "listings"]))
             questions (get request "questions")]
         (swap! events conj {:port (.getPort (.getRemoteAddress x)) :indices indices
                             :auth (.getFirst (.getRequestHeaders x) "Authorization")
                             :correlation (.getFirst (.getRequestHeaders x) "X-Correlation-Id")})
         (respond x 200 {:model "replay" :usage {:cost 0.125}
                         :answers (into (sorted-map-by #(compare %2 %1))
                                        (mapcat (fn [i]
                                                  (:answers (fixture/response-for
                                                             (filter #(.startsWith ^String % (str "i" i "_")) (keys questions))
                                                             {:fit "direct" :evidence "strong" :condition "used"
                                                              :risk (if (even? i) "none" "suspicious")})))
                                                indices))})))
     (fn [url]
       (with-redefs [infra/read-api-key (constantly "fixture")
                     jev/endpoint (constantly url)
                     infra/cfg (fn [& path] (if (= [:jev :concurrency] path) 1 (apply config path)))]
         (let [result (jev/select-cards "ноутбук" cards {:status-cb #(swap! events conj %)} )
               [status & requests] @events
               rows (:cards result)]
           (is (= "Проверяю полные объявления: 12 шт.…" status))
           (is (< 1 (count requests)))
           (is (= (range 12) (mapcat :indices requests)))
           (is (= 1 (count (set (map :port requests)))))
           (is (every? #(= "Bearer fixture" (:auth %)) requests))
           (is (every? (comp some? :correlation) requests))
           (is (apply distinct? (map :correlation requests)))
           (is (= (* 0.125 (count requests)) (get-in result [:selection :cost-usd])))
           (is (= (concat (range 0 12 2) (range 1 12 2)) (map :id rows)))
           (is (every? (fn [{:keys [id decision] :as row}]
                         (and (= (nth cards id) (dissoc row :rank-score :decision))
                              (if (even? id)
                                (and (= :direct (:fit decision)) (empty? (:warnings decision)))
                                (and (= :possible (:fit decision)) (seq (:warnings decision)))))) rows))))))))

(deftest unsuccessful-http-status-cannot-admit-a-valid-looking-body
  (serve (fn [x]
           (let [questions (get (json/parse-string (slurp (.getRequestBody x))) "questions")]
             (respond x 429 (fixture/response-for (keys questions) {:fit "direct" :evidence "strong"
                                                                    :condition "used" :risk "none"}))))
         (fn [url]
           (with-redefs [jev/endpoint (constantly url) infra/read-api-key (constantly "fixture")]
             (is (fixture/unavailable? #(jev/select-cards "ноутбук" [fixture/card] {})))))))
