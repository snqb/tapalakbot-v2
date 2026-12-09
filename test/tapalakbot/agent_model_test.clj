(ns tapalakbot.agent-model-test
  (:require [cheshire.core :as json]
            [clj-harness.infra :as infra]
            [clojure.test :refer [deftest is]]
            [tapalakbot.agent-model :as model])
  (:import [com.sun.net.httpserver HttpServer HttpHandler]
           [java.net InetSocketAddress]))

(defn- sse [events]
  (str (apply str (map #(str "data: " (json/generate-string %) "\n\n") events))
       "data: [DONE]\n\n"))

(defn- response-chunk [delta finish]
  {:id "reply-1" :object "chat.completion.chunk" :created 1 :model "example/model"
   :choices [{:index 0 :delta delta :finish_reason finish}]})

(deftest streaming-roundtrip-and-provider-failure
  (let [requests (atom [])
        result-ref (atom nil)
        failure? (atom false)
        truncated? (atom false)
        server (HttpServer/create (InetSocketAddress. "127.0.0.1" 0) 0)
        stream (sse [(response-chunk {:role "assistant"
                                      :reasoning_details [{:type "reasoning.text"
                                                           :id "opaque-1" :index 0
                                                           :text "private reasoning"
                                                           :signature "server-signed-opaque"}]
                                      :tool_calls [{:index 0 :id "call-new" :type "function"
                                        :function {:name "sea" :arguments "{\"user_"}}]} nil)
                     (response-chunk {:tool_calls [{:index 0 :function {:name "rch" :arguments "want\":\"чай\"}"}}]} nil)
                     (response-chunk {} "tool_calls")
                     {:id "reply-1" :object "chat.completion.chunk" :created 1
                      :model "example/model" :choices []
                      :usage {:prompt_tokens 17 :completion_tokens 8 :total_tokens 25}}])]
    (.createContext server "/" (reify HttpHandler
                                 (handle [_ exchange]
                                   (swap! requests conj
                                          {:path (str (.getRequestURI exchange))
                                           :authorization (.getFirst (.getRequestHeaders exchange) "Authorization")
                                           :body (json/parse-string (slurp (.getRequestBody exchange)))
                                           :port (.getPort (.getRemoteAddress exchange))})
                                   (let [body (.getBytes (cond @failure? "provider failed"
                                                               @truncated? (sse [(response-chunk
                                                                                  {:role "assistant" :tool_calls
                                                                                   [{:index 0 :id "partial" :type "function"
                                                                                     :function {:name "tracking" :arguments "{}"}}]}
                                                                                  "length")])
                                                               :else stream) "UTF-8")]
                                     (.set (.getResponseHeaders exchange) "Content-Type" "text/event-stream")
                                     (.sendResponseHeaders exchange (if @failure? 503 200) (count body))
                                     (with-open [out (.getResponseBody exchange)] (.write out body))))))
    (.start server)
    (try
      (with-redefs [infra/read-api-key (constantly "loopback-secret")
                    tapalakbot.agent-model/base-url
                    (constantly (str "http://127.0.0.1:" (.getPort (.getAddress server)) "/api/v1"))]
        (let [result (model/complete!
                      {:model "example/model"
                       :messages [{"role" "user" "content" "Найди чай"}
                                  {"role" "assistant" "content" nil
                                   "tool_calls" [{"id" "call-old" "type" "function"
                                                  "function" {"name" "search" "arguments" "{}"}}]}
                                  {"role" "tool" "tool_call_id" "call-old" "content" "previous result"}]
                       :tools [{:name "search" :description "Search" :schema
                                [:map [:user_want :string] [:limit {:optional true} [:maybe :int]]]
                                :execute identity}]})
              {:keys [path authorization body]} (first @requests)]
          (reset! result-ref result)
          (is (= "/api/v1/chat/completions" path))
          (is (= "Bearer loopback-secret" authorization))
          (is (= "example/model" (get body "model")))
          (is (= 4096 (or (get body "max_tokens") (get body "max_completion_tokens"))))
          (is (= true (get body "stream")))
          (is (= true (get-in body ["stream_options" "include_usage"])))
          (is (not (clojure.string/includes? (json/generate-string body) "loopback-secret")))
          (is (= "call-old" (get-in body ["messages" 2 "tool_call_id"])))
          (is (= "object" (get-in body ["tools" 0 "function" "parameters" "type"])))
          (is (= ["user_want"] (get-in body ["tools" 0 "function" "parameters" "required"])))
          (is (= [{"type" "integer"} {"type" "null"}]
                 (get-in body ["tools" 0 "function" "parameters" "properties" "limit" "oneOf"])))
          (is (= [{"id" "call-new" "type" "function"
                   "function" {"name" "search" "arguments" "{\"user_want\":\"чай\"}"}}]
                 (:tool-calls result)))
          (is (= {:prompt-tokens 17 :completion-tokens 8} (:usage result)))
          (is (= "server-signed-opaque" (get-in result [:provider-metadata "reasoning_details" 0 "signature"])))
          (is (= "" (:content result))))
        (let [first-client (:client @@#'tapalakbot.agent-model/client-cache)]
          (model/complete! {:model "another/model"
                            :messages [{"role" "user" "content" "x"}
                                       {"role" "assistant" "content" (:content @result-ref)
                                        "provider_metadata" (:provider-metadata @result-ref)
                                        "tool_calls" (:tool-calls @result-ref)}
                                       {"role" "tool" "tool_call_id" "call-new" "content" "found"}]
                            :tools []})
          (is (identical? first-client (:client @@#'tapalakbot.agent-model/client-cache)))
          (is (= "another/model" (get-in (second @requests) [:body "model"])))
          (is (= "server-signed-opaque"
                 (get-in (second @requests) [:body "messages" 1 "reasoning_details" 0 "signature"])))
          (is (= (get-in @result-ref [:provider-metadata "reasoning_details"])
                 (get-in (second @requests) [:body "messages" 1 "reasoning_details"])))
          (is (= (:port (first @requests)) (:port (second @requests)))))
        (reset! truncated? true)
        (is (thrown-with-msg? clojure.lang.ExceptionInfo #"completion unavailable"
                              (model/complete! {:model "example/model" :messages [{"role" "user" "content" "x"}]
                                                :tools []})))
        (reset! failure? true)
        (is (thrown-with-msg? clojure.lang.ExceptionInfo #"completion unavailable"
                              (model/complete! {:model "example/model" :messages [{"role" "user" "content" "x"}]
                                                :tools []})))
        (is (= 4 (count @requests))))
      (finally
        (reset! @#'tapalakbot.agent-model/client-cache nil)
        (.stop server 0)))))

(deftest provider-cache-is-single-entry
  (let [client #'tapalakbot.agent-model/provider-client
        cache @#'tapalakbot.agent-model/client-cache]
    (try
      (let [first-client (client "http://127.0.0.1:1/v1" "key-a")]
        (is (identical? first-client (client "http://127.0.0.1:1/v1" "key-a")))
        (is (not (identical? first-client (client "http://127.0.0.1:1/v1" "key-b"))))
        (let [second-client (:client @cache)]
          (is (not (identical? second-client (client "http://127.0.0.1:2/v1" "key-b"))))))
      (finally (reset! cache nil)))))
