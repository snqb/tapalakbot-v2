(ns tapalakbot.agent-graph-test
  (:require [clojure.test :refer [deftest is testing]]
            [tapalakbot.agent-graph :as graph]
            [tapalakbot.agent-model :as model]))

(def ^:dynamic *owner* nil)

(defn- call [id name args]
  {"id" id "type" "function" "function" {"name" name "arguments" args}})

(defn- input [tools]
  {:messages [{"role" "user" "content" "test"}] :tools tools :model "test"
   :max-turns 7 :dialogue-id "dialogue" :trace-id "trace"})

(deftest bounded-graph-preserves-binding-and-final-call
  (let [requests (atom []) executions (atom [])
        tool {:name "test" :schema [:map [:n :int]]
              :execute (fn [args] (swap! executions conj [*owner* args]) "ok")}]
    (binding [*owner* :owner]
      (with-redefs [model/complete!
                    (fn [request]
                      (let [n (count (swap! requests conj request))]
                        (if (<= n 7)
                          {:content nil :tool-calls [(call (str n) "test" "{\"n\":1}")]}
                          {:content "finished" :tool-calls []})))]
        (is (= {:content "finished"} (graph/run! (input [tool]))))))
    (is (= 8 (count @requests)))
    (is (= [] (:tools (last @requests))))
    (is (= (repeat 7 [:owner {"n" 1}]) @executions))))

(deftest direct-result-and-invalid-batch
  (let [executions (atom 0)
        tool {:name "search" :schema [:map [:n :int]]
              :execute (fn [_] (swap! executions inc)
                         {:return-direct? true :content "catalog" :structured {:delivery :catalog}})}]
    (testing "a sole real direct result is delivered"
      (with-redefs [model/complete! (fn [_] {:tool-calls [(call "1" "search" "{\"n\":1}")]})]
        (is (= {:content "catalog" :tool-outputs [{:delivery :catalog}]}
               (graph/run! (input [tool]))))))
    (testing "invalid sibling blocks the batch and recovery returns model content"
      (let [requests (atom 0)]
        (with-redefs [model/complete! (fn [_]
                                       (if (= 1 (swap! requests inc))
                                         {:tool-calls [(call "2" "search" "{\"n\":1}")
                                                       (call "3" "unknown" "{}")]} 
                                         {:content "recovered" :tool-calls []}))]
          (is (= {:content "recovered"} (graph/run! (input [tool]))))))
      (is (= 1 @executions)))))

(deftest mixed-batch-does-not-deliver-or-replay
  (let [executions (atom [])
        requests (atom [])
        search {:name "search" :schema [:map]
                :execute (fn [_] (swap! executions conj :search)
                           {:return-direct? true :content "catalog" :structured {:delivery :catalog}})}
        other {:name "other" :schema [:map]
               :execute (fn [_] (swap! executions conj :other) "done")}]
    (with-redefs [model/complete!
                  (fn [request]
                    (case (count (swap! requests conj request))
                      1 {:tool-calls [(call "a" "search" "{}") (call "b" "other" "{}")]
                         :provider-metadata {"opaque" "value"}}
                      2 {:tool-calls [(call "a" "search" "{}")]}
                      {:content "finished" :tool-calls []}))]
      (is (= {:content "finished"} (graph/run! (input [search other]))))
      (is (= [:search :other] @executions))
      (is (= {"opaque" "value"}
             (get (first (filter #(= "assistant" (get % "role"))
                                 (:messages (second @requests)))) "provider_metadata")))
      (is (= ["catalog" "done"]
             (mapv #(get % "content") (take-last 2 (:messages (second @requests))))))
      (is (re-find #"already used" (get (last (:messages (last @requests))) "content"))))))

(deftest unavailable-propagates
  (with-redefs [model/complete! (fn [_] (throw (ex-info "offline" {:type :unavailable})))]
    (is (thrown? Exception (graph/run! (input []))))))
