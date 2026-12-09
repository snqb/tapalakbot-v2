(ns tapalakbot.agent-model
  (:require [cheshire.core :as json]
            [clj-harness.infra :as infra]
            [clojure.string :as str]
            [malli.json-schema :as json-schema])
  (:import [com.openai.client.okhttp OpenAIOkHttpClient]
           [com.openai.core JsonValue]
           [com.openai.helpers ChatCompletionAccumulator]
           [com.openai.models.chat.completions ChatCompletionCreateParams ChatCompletionCreateParams$Body]
           [java.time Duration]
           [okhttp3 OkHttpClient$Builder Protocol]))

(defn- base-url []
  (let [configured (some-> (System/getenv "OPENROUTER_BASE_URL") str/trim not-empty)]
    (-> (or configured "https://openrouter.ai/api/v1")
        (str/replace #"/chat/completions/?$" "")
        (str/replace #"/+$" ""))))

;; A single bounded provider entry shares the SDK's connection pool across models.
(defonce ^:private client-cache (atom nil))

(defn- new-client [url key]
  (let [http (-> (OkHttpClient$Builder.)
                 (.protocols [Protocol/HTTP_1_1])
                 (.retryOnConnectionFailure false)
                 .build)]
    (-> (OpenAIOkHttpClient/builder)
        (.okHttpClient http)
        (.baseUrl url)
        (.apiKey key)
        (.timeout (Duration/ofSeconds 120))
        (.maxRetries 0)
        .build)))

(defn- provider-client [url key]
  (locking client-cache
    (let [cached @client-cache]
      (if (and (= url (:url cached)) (= key (:key cached)))
        (:client cached)
        (let [client (new-client url key)]
          (reset! client-cache {:url url :key key :client client})
          client)))))

(defn- message-for-provider [message]
  (let [metadata (get message "provider_metadata")]
    (cond-> (dissoc message "provider_metadata")
      metadata (merge metadata))))

(defn- request-params [{:keys [model messages tools]}]
  (let [body (cond-> {"model" model
                      "messages" (mapv message-for-provider messages)
                      "max_tokens" 4096
                      "stream_options" {"include_usage" true}}
               (seq tools) (assoc "tools"
                                  (mapv (fn [{:keys [name description schema]}]
                                          {"type" "function"
                                           "function" {"name" name "description" description
                                                       "parameters" (json/parse-string
                                                                     (json/generate-string (json-schema/transform schema)))}})
                                        tools)))]
    (-> (ChatCompletionCreateParams/builder)
        (.body (.convert (JsonValue/from body) ChatCompletionCreateParams$Body))
        .build)))

(defn- append-reasoning [details chunk]
  (reduce (fn [result choice]
            (if-let [value (some-> choice .delta (.orElse nil) ._allProperties (get "reasoning_details"))]
              (into result (.convert value Object))
              result))
          details (or (some-> chunk .choices (.orElse nil)) [])))

(defn- append-tool-names [names chunk]
  (reduce (fn [result choice]
            (reduce (fn [result call]
                      (if-let [name (some-> call .function (.orElse nil) .name (.orElse nil))]
                        (update result (.indexOrThrow call) (fnil str "") name)
                        result))
                    result
                    (or (some-> choice .delta (.orElse nil) .toolCalls (.orElse nil)) [])))
          names (or (some-> chunk .choices (.orElse nil)) [])))

(defn- response-map [completion details names]
  (let [choice (first (.choicesOrThrow completion))
        message (.messageOrThrow choice)
        usage (some-> completion .usage (.orElse nil))]
    ;; A complete-looking JSON argument in a truncated stream is not an
    ;; authorization to execute it: a sibling call could still be missing.
    (when-not (#{"stop" "tool_calls"} (.asString (.finishReasonOrThrow choice)))
      (throw (ex-info "Incomplete provider response" {})))
    (cond-> {:content (or (some-> message .content (.orElse nil)) "")
             :tool-calls (mapv (fn [index call]
                                 (let [call (.asFunction call)
                                       function (.functionOrThrow call)]
                                   {"id" (.idOrThrow call) "type" "function"
                                    "function" {"name" (get names index (.nameOrThrow function))
                                                "arguments" (.argumentsOrThrow function)}}))
                               (range) (or (some-> message .toolCalls (.orElse nil)) []))
             :usage {:prompt-tokens (some-> usage .promptTokens (.orElse nil))
                     :completion-tokens (some-> usage .completionTokens (.orElse nil))}}
      (seq details) (assoc :provider-metadata {"reasoning_details" details}))))

(defn complete!
  "Complete one streaming turn; opaque provider metadata is returned only for in-loop replay."
  [request]
  (let [key (some-> (infra/read-api-key :openrouter) str/trim not-empty)]
    (when-not key
      (throw (ex-info "OpenRouter API key unavailable" {})))
    (try
      (let [client (provider-client (base-url) key)
            accumulator (ChatCompletionAccumulator/create)
            details (volatile! [])
            names (volatile! {})]
        (with-open [response (-> client .chat .completions (.createStreaming (request-params request)))]
          (doseq [chunk (iterator-seq (.iterator (.stream response)))]
            (.accumulate accumulator chunk)
            (vswap! details append-reasoning chunk)
            (vswap! names append-tool-names chunk))
          (response-map (.chatCompletion accumulator) @details @names)))
      (catch Exception _
        (throw (ex-info "OpenRouter completion unavailable" {}))))))
