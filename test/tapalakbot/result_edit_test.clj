(ns tapalakbot.result-edit-test
  (:require [cheshire.core :as json]
            [clojure.test :refer [deftest is]]
            [tapalakbot.result-edit :as edit])
  (:import [com.sun.net.httpserver HttpServer HttpHandler]
           [java.net InetSocketAddress]
           [java.net.http HttpResponse]))

(deftest proxy-edit-sends-native-rich-document-to-exact-message
  (let [requests (atom [])
        server (HttpServer/create (InetSocketAddress. "127.0.0.1" 0) 0)]
    (.createContext server "/telegram/editMessageText"
                    (reify HttpHandler
                      (handle [_ exchange]
                        (swap! requests conj {:authorization (.getFirst (.getRequestHeaders exchange) "Authorization")
                                              :body (json/parse-string (slurp (.getRequestBody exchange)))})
                        (let [bytes (.getBytes "{\"ok\":true,\"result\":{\"message_id\":7}}" "UTF-8")]
                          (.sendResponseHeaders exchange 200 (alength bytes))
                          (with-open [out (.getResponseBody exchange)] (.write out bytes))))))
    (.start server)
    (try
      (with-redefs-fn {#'edit/credentials (fn [] {:token "test-token"
                                                   :proxy (str "http://127.0.0.1:"
                                                               (.getPort (.getAddress server)) "/telegram")})}
        #(is (= :confirmed (edit/edit-message! -100 7 :rich "<p>Товар</p>" {"inline_keyboard" []}))))
      (let [{:keys [authorization body]} (first @requests)]
        (is (= "Bearer test-token" authorization))
        (is (= -100 (get body "chat_id")))
        (is (= 7 (get body "message_id")))
        (is (= {"html" "<p>Товар</p>"} (get body "rich_message")))
        (is (not (contains? body "text"))))
      (finally (.stop server 0)))))

(deftest direct-edit-uses-token-url-without-bearer
  (let [seen (atom nil)]
    (with-redefs-fn {#'edit/credentials (fn [] {:token "test-token"})
                     #'edit/send-request (fn [request]
                                           (reset! seen request)
                                           (proxy [HttpResponse] []
                                             (statusCode [] 200)
                                             (body [] "{\"ok\":true,\"result\":{\"message_id\":7}}")))}
      #(is (= :confirmed (edit/edit-message! 42 7 :rich "<p>x</p>" {}))))
    (is (= "https://api.telegram.org/bottest-token/editMessageText" (str (.uri @seen))))
    (is (not (.isPresent (.firstValue (.headers @seen) "Authorization"))))))

(deftest bot-api-rejection-differs-from-ambiguous-gateway-failure
  (let [response (atom [400 "{\"ok\":false,\"error_code\":400}"])]
    (with-redefs-fn
      {#'edit/credentials (fn [] {:token "test-token"})
       #'edit/send-request (fn [_]
                             (let [[status json] @response]
                               (proxy [HttpResponse] []
                                 (statusCode [] status)
                                 (body [] json))))}
      (fn []
        (is (= :rejected (edit/edit-message! 42 7 :rich "<p>x</p>" {})))
        (reset! response [502 "{\"ok\":false}"])
        (is (= :unknown (edit/edit-message! 42 7 :rich "<p>x</p>" {})))
        (reset! response [400 (json/generate-string
                              {"ok" false "error_code" 400
                               "description" "Bad Request: message is not modified: specified new message content and reply markup are exactly the same"})])
        (is (= :confirmed (edit/edit-message! 42 7 :rich "<p>x</p>" {})))))))
