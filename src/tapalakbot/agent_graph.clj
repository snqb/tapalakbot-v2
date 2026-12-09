(ns tapalakbot.agent-graph
  (:require [cheshire.core :as json]
            [clj-harness.observe :as observe]
            [clj-harness.stream :as stream]
            [clojure.walk :as walk]
            [malli.core :as m]
            [tapalakbot.agent-model :as model])
  (:import [java.util.concurrent CompletableFuture CompletionException ExecutionException]
           [org.bsc.langgraph4j GraphDefinition GraphRunnerException RunnableConfig StateGraph]
           [org.bsc.langgraph4j.action AsyncEdgeAction AsyncNodeAction]
           [org.bsc.langgraph4j.state AgentState AgentStateFactory]))

(defn- elapsed-ms [start]
  (long (/ (- (System/nanoTime) start) 1000000)))

(defn- state-data [^AgentState state]
  (get (.data state) "data"))

(defn- node [f]
  (reify AsyncNodeAction
    (^CompletableFuture apply [_ ^AgentState state]
      (try
        (let [data (state-data state)]
          (CompletableFuture/completedFuture
           {"data" (with-bindings (:bindings data) (f data))}))
        (catch Throwable e (CompletableFuture/failedFuture e))))))

(defn- edge [f]
  (reify AsyncEdgeAction
    (^CompletableFuture apply [_ ^AgentState state]
      (try (CompletableFuture/completedFuture (f (state-data state)))
           (catch Throwable e (CompletableFuture/failedFuture e))))))

(defn- observe-call! [state event]
  (observe/record! (merge {:dialogue-id (:dialogue-id state)
                           :trace-id (:trace-id state)} event)))

(defn- model-node [{:keys [messages tools model rounds max-turns status-cb] :as state}]
  (let [final? (>= rounds max-turns)
        started (System/nanoTime)]
    (when final? (stream/notify-status! status-cb :max-turns))
    (try
      (let [response (model/complete! {:model model :messages messages
                                       :tools (if final? [] tools)})
            calls (vec (:tool-calls response))
            usage (:usage response)
            total (when (and (number? (:prompt-tokens usage))
                             (number? (:completion-tokens usage)))
                    (+ (:prompt-tokens usage) (:completion-tokens usage)))]
        (when (and final? (seq calls))
          (throw (ex-info "Model returned tool calls after tool limit" {:type :agent-unavailable})))
        (when (some #(not (and (string? (get % "id")) (seq (get % "id")))) calls)
          (throw (ex-info "Model returned a tool call without an ID" {:type :agent-unavailable})))
        (observe-call! state (merge {:type :llm-call :model model :ok? true :stream? true
                                     :latency-ms (elapsed-ms started) :total-tokens total} usage))
        (if (seq calls)
          (assoc state :calls calls
                 :messages (conj messages
                                 (cond-> {"role" "assistant" "content" (:content response)
                                          "tool_calls" calls}
                                   (:provider-metadata response)
                                   (assoc "provider_metadata" (:provider-metadata response)))))
          (assoc state :result {:content (:content response)} :calls [])))
      (catch Exception e
        (observe-call! state {:type :llm-call :model model :ok? false
                              :latency-ms (elapsed-ms started)
                              :error-class (.getName (class e))})
        (throw e)))))

(defn- parse-call [tool-map seen call]
  (let [id (get call "id")
        name (get-in call ["function" "name"])
        tool (get tool-map name)
        raw (get-in call ["function" "arguments"])
        args (try (when (string? raw) (json/parse-string raw false))
                  (catch Exception _ nil))]
    (cond
      (not (and (string? id) (not (empty? id)))) {:id id :name name :error "Missing tool call ID."}
      (contains? seen id) {:id id :name name :error "Tool call ID already used; not executed again."}
      (nil? tool) {:id id :name name :error "Unknown tool."}
      (not (map? args)) {:id id :name name :error "Tool arguments must be a JSON object."}
      (not (m/validate (:schema tool) (walk/keywordize-keys args)))
      {:id id :name name :error "Tool arguments do not match the schema."}
      :else {:id id :name name :args args :tool tool})))

(defn- execute-call [state {:keys [id name args tool error]}]
  (if error
    {:id id :content (str "Tool error: " error)}
    (let [start (System/nanoTime)]
      (stream/notify-status! (:status-cb state) :tool-call :tool-name name)
      (try
        (let [result ((:execute tool) args)
              output (cond
                       (string? result) {:id id :content result}
                       (and (map? result) (true? (:return-direct? result))
                            (string? (:content result)))
                       {:id id :content (:content result) :direct? true :structured (:structured result)}
                       :else (throw (ex-info "Invalid tool result" {:type :agent-unavailable})))]
          (observe-call! state {:type :tool :name name :ok? true
                                :elapsed (elapsed-ms start)})
          output)
        (catch InterruptedException e
          (.interrupt (Thread/currentThread))
          (throw e))
        (catch Exception e
          (observe-call! state {:type :tool :name name :ok? false
                                :elapsed (elapsed-ms start)
                                :error-class (.getName (class e))})
          {:id id :content "Tool failed; do not assume it succeeded or repeat it without new information."})))))

(defn- tool-node [{:keys [calls tools seen messages] :as state}]
  (let [tool-map (into {} (map (juxt :name identity)) tools)
        parsed (mapv #(parse-call tool-map seen %) calls)
        ids (mapv :id parsed)
        invalid? (or (some :error parsed) (not= (count ids) (count (set ids))))
        results (if invalid?
                  (mapv (fn [{:keys [id name error]}]
                          (observe-call! state {:type :tool :name name :elapsed 0
                                                :ok? false :error-class "InvalidToolCall"})
                          {:id id :content (str "Tool error: " (or error "Batch not executed because a call was invalid or duplicated."))}) parsed)
                  (mapv #(execute-call state %) parsed))
        direct (when (and (= 1 (count results)) (:direct? (first results))) (first results))]
    (when-not direct (stream/notify-status! (:status-cb state) :after-tool))
    (cond-> (assoc state :rounds (inc (:rounds state))
                   :seen (into seen (remove nil?) ids)
                   :messages (into messages (map (fn [{:keys [id content]}]
                                                  {"role" "tool" "tool_call_id" id "content" content}) results)))
      direct (assoc :result (cond-> {:content (:content direct)}
                              (= {:delivery :catalog} (:structured direct))
                              (assoc :tool-outputs [(:structured direct)]))))))

(defn- compile-graph []
  (let [factory (reify AgentStateFactory (apply [_ data] (AgentState. data)))
        graph (StateGraph. ^AgentStateFactory factory)]
    (.addNode graph "model" ^AsyncNodeAction (node model-node))
    (.addNode graph "tools" ^AsyncNodeAction (node tool-node))
    (.addEdge graph GraphDefinition/START "model")
    (.addConditionalEdges graph "model" ^AsyncEdgeAction
                          (edge #(if (:result %) "end" "tools"))
                          {"end" GraphDefinition/END "tools" "tools"})
    (.addConditionalEdges graph "tools" ^AsyncEdgeAction
                          (edge #(if (:result %) "end" "model"))
                          {"end" GraphDefinition/END "model" "model"})
    (.compile graph)))

(def ^:private compiled-graph (delay (compile-graph)))

(defn run!
  "Invoke an isolated bounded graph. Provider/graph failures propagate; a failed tool is
   reported to the model without retrying the side effect. No generated text controls delivery."
  [{:keys [messages tools model max-turns status-cb dialogue-id trace-id]}]
  (let [graph @compiled-graph
        state {:messages messages :tools tools :model model :max-turns max-turns
               :status-cb status-cb :dialogue-id dialogue-id :trace-id trace-id
               :bindings (get-thread-bindings) :rounds 0 :seen #{}}
        config (-> (RunnableConfig/builder)
                   (.disableCloneState)
                   (.recursionLimit (+ 4 (* 2 max-turns)))
                   (.build))]
    (stream/notify-status! status-cb :starting)
    (try
      (let [result (.invoke graph {"data" state} config)]
        (if (.isPresent result)
          (or (:result (state-data (.get result)))
              (throw (ex-info "Graph ended without a result" {:type :agent-unavailable})))
          (throw (ex-info "Graph returned no state" {:type :agent-unavailable}))))
      (catch GraphRunnerException e
        (let [cause (loop [cause e]
                      (if (and (or (instance? GraphRunnerException cause)
                                   (instance? CompletionException cause)
                                   (instance? ExecutionException cause))
                               (.getCause cause))
                        (recur (.getCause cause))
                        cause))]
          (when (instance? InterruptedException cause)
            (.interrupt (Thread/currentThread)))
          (throw cause))))))
