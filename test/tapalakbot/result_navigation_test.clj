(ns tapalakbot.result-navigation-test
  (:require [cheshire.core :as json]
            [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [clojure.test :refer [deftest is]]
            [tapalakbot.bot :as bot]
            [tapalakbot.core :as core]
            [tapalakbot.result-edit :as edit]
            [tapalakbot.result-store :as store])
  (:import [com.sun.net.httpserver HttpServer HttpHandler]
           [java.net InetSocketAddress]))

(deftest accepted-edit-with-lost-response-reconciles-visible-cursor
  (let [requests (atom [])
        views (atom [])
        server (HttpServer/create (InetSocketAddress. "127.0.0.1" 0) 0)
        cards (mapv (fn [n] {:id n :title (str "Item " n) :price n :currency "KGS"
                             :url (str "https://lalafo.kg/ad/" n)}) (range 1 13))]
    (.createContext server "/telegram/editMessageText"
                    (reify HttpHandler
                      (handle [_ exchange]
                        (let [body (json/parse-string (slurp (.getRequestBody exchange)))
                              count-now (count (swap! requests conj body))
                              status (if (= count-now 1) 502 200)
                              text (if (= status 502) "gateway lost upstream response"
                                       "{\"ok\":true,\"result\":{\"message_id\":7}}")
                              bytes (.getBytes text "UTF-8")]
                          (.sendResponseHeaders exchange status (alength bytes))
                          (with-open [out (.getResponseBody exchange)] (.write out bytes))))))
    (.start server)
    (try
      (with-redefs-fn
        {#'store/result-pools (atom {})
         #'store/ad-cache (atom {})
         #'edit/credentials (fn [] {:token "test-token"
                                     :proxy (str "http://127.0.0.1:"
                                                 (.getPort (.getAddress server)) "/telegram")})
         #'tg/answer-callback-query (fn [& _])
         #'core/remember-view! (fn [_ page] (swap! views conj (mapv :id page)))}
        (fn []
          (let [owner "tg-42:-100:17"
                cursor (store/cache-result-pool! owner "q" cards 5 {:cards cards})
                base {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17 :msg-id 7}
                handle @#'bot/handle-callback]
            (store/cache-search! owner "task" {:cards cards})
            (store/cache-ads! owner cards)
            (store/bind-result-message! owner cursor 7 :rich)
            (handle (assoc base :data (str "page:" cursor)))
            (is (= [[]] @views))
            (is (nil? (store/get-ad owner 1)))
            (is (= cards (:cards (store/cached-search owner "task"))))
            (let [buttons (mapcat identity (get-in (first @requests) ["reply_markup" "inline_keyboard"]))
                  next-data (some #(let [v (get % "callback_data")]
                                     (when (str/starts-with? v "page:") v)) buttons)]
              (is (string? next-data))
              (handle (assoc base :data next-data :msg-id 8))
              (is (= 1 (count @requests)))
              (handle (assoc base :data next-data))
              (is (= [[] [6 7 8 9 10] [11 12]] @views))
              (is (= [7 7] (mapv #(get % "message_id") @requests)))
              (is (every? #(and (contains? % "rich_message") (not (contains? % "text"))) @requests))
              (handle (assoc base :data (str "page:" cursor)))
              (handle (assoc base :data next-data))
              (is (= 2 (count @requests)))
              (is (= 1 (:id (store/get-ad owner 1))))))))
      (finally (.stop server 0)))))

(deftest old-button-retry-after-lost-response-confirms-the-already-visible-page
  (let [requests (atom []) payloads (atom []) views (atom [])
        encode json/generate-string
        cards (mapv #(hash-map :id % :title (str "Item " %) :price % :currency "KGS")
                    (range 1 13))]
    (with-redefs-fn
      {#'store/result-pools (atom {})
       #'store/ad-cache (atom {})
       #'edit/credentials (fn [] {:token "test-token"})
       #'json/generate-string (fn [body] (swap! payloads conj body) (encode body nil))
       #'edit/send-request
       (fn [request]
         (swap! requests conj request)
         (let [first? (= 1 (count @requests))]
           (proxy [java.net.http.HttpResponse] []
             (statusCode [] (if first? 502 400))
             (body [] (if first? "upstream response lost"
                          "{\"ok\":false,\"description\":\"Bad Request: message is not modified\"}")))))
       #'tg/answer-callback-query (fn [& _])
       #'core/remember-view! (fn [_ page] (swap! views conj (mapv :id page)))}
      (fn []
        (let [owner "tg-42:-100:17"
              cursor (store/cache-result-pool! owner "q" cards 5 {:cards cards})
              message {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17
                       :msg-id 7 :data (str "page:" cursor)}
              handle @#'bot/handle-callback]
          (store/cache-ads! owner cards)
          (store/bind-result-message! owner cursor 7 :rich)
          (handle message)
          (is (= [[]] @views))
          (handle message)
          (is (= [[] [6 7 8 9 10]] @views))
          (is (= 2 (count @requests)))
          (is (= (first @payloads) (second @payloads))
              "retry must use the identical content and proposed visible cursor")
          (handle message)
          (is (= 2 (count @requests)) "the confirmed old cursor cannot advance again")
          (is (= 6 (:id (store/get-ad owner 6)))))))))

(deftest rejected-and-uncertain-menu-edits-preserve-the-numbered-view
  (let [requests (atom [])
        views (atom [])
        server (HttpServer/create (InetSocketAddress. "127.0.0.1" 0) 0)
        cards (mapv (fn [n] {:id n :title (str "Item " n) :price n :currency "KGS"
                             :url (str "https://lalafo.kg/ad/" n)}) (range 1 9))]
    (.createContext server "/telegram/editMessageText"
                    (reify HttpHandler
                      (handle [_ exchange]
                        (let [body (json/parse-string (slurp (.getRequestBody exchange)))
                              n (count (swap! requests conj body))
                              status (case n 1 400 2 502 200)
                              text (case n
                                     1 "{\"ok\":false,\"error_code\":400}"
                                     2 "upstream response lost"
                                     "{\"ok\":true,\"result\":{\"message_id\":7}}")
                              bytes (.getBytes text "UTF-8")]
                          (.sendResponseHeaders exchange status (alength bytes))
                          (with-open [out (.getResponseBody exchange)] (.write out bytes))))))
    (.start server)
    (try
      (with-redefs-fn
        {#'store/result-pools (atom {})
         #'store/ad-cache (atom {})
         #'edit/credentials (fn [] {:token "test-token"
                                     :proxy (str "http://127.0.0.1:"
                                                 (.getPort (.getAddress server)) "/telegram")})
         #'tg/answer-callback-query (fn [& _])
         #'core/remember-view! (fn [_ page] (swap! views conj (mapv :id page)))}
        (fn []
          (let [owner "tg-42:-100:17"
                cursor (store/cache-result-pool! owner "q" cards 5 {:cards cards})
                base {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17 :msg-id 7}
                handle @#'bot/handle-callback
                open (assoc base :data (str "order:" cursor))]
            (store/cache-ads! owner cards)
            (store/bind-result-message! owner cursor 7 :rich)
            (handle open)
            (is (= 1 (:id (store/get-ad owner 1))))
            (is (empty? @views))
            (handle open)
            (is (= 1 (:id (store/get-ad owner 1))))
            (is (empty? @views))
            (let [opened (second @requests)
                  buttons (mapcat identity (get-in opened ["reply_markup" "inline_keyboard"]))
                  close-data (some #(let [v (get % "callback_data" "")]
                                      (when (str/starts-with? v "order-close:") v)) buttons)]
              (is (= (get-in (first @requests) ["rich_message" "html"])
                     (get-in opened ["rich_message" "html"])))
              (is (string? close-data))
              (handle (assoc base :data close-data :msg-id 8))
              (is (= 2 (count @requests)))
              (handle (assoc base :data close-data))
              (is (= 3 (count @requests)))
              (is (= (get-in opened ["rich_message" "html"])
                     (get-in (last @requests) ["rich_message" "html"])))
              (is (= [7 7 7] (mapv #(get % "message_id") @requests)))
              (is (= 1 (:id (store/get-ad owner 1))))
              (is (empty? @views))
              (handle open)
              (handle (assoc base :data close-data))
              (is (= 3 (count @requests)))))))
      (finally (.stop server 0)))))
