(ns tapalakbot.agent-turn
  "Run one graph against the existing conversation snapshot. Only the caller that
   finishes grounding may append an assistant message or save the session."
  (:require [clj-harness.infra :as infra]
            [clj-harness.observe :as observe]
            [clj-harness.session.sqlite :as sqlite]
            [clojure.java.io :as io]
            [com.brunobonacci.mulog :as u]
            [tapalakbot.agent-graph :as graph]))

(defn session-store
  ([] (session-store (or (System/getenv "SESSION_DB_PATH") "data/tapalakbot-sessions.db")))
  ([path]
   (io/make-parents path)
   (let [db (sqlite/create path)]
     {:config {:name "tapalakbot"} :sessions (atom {}) :persistence db
      :on-save (fn [id session] ((:snapshot-save db) "tapalakbot" id @session))})))

(defn- message [role content] {"role" role "content" content})

(defn remember-reply! [session text reply]
  (swap! session update "messages" (fnil into [])
         [(message "user" text) (message "assistant" reply)]))

(defn- recent-history [messages]
  ;; Preserve complete recent messages; the durable buying task is supplied
  ;; independently of this window. Do not generate a summary before a search.
  (loop [history () size 0 remaining (rseq (vec messages))]
    (if-let [msg (first remaining)]
      (let [n (+ size (count (get msg "content")))]
        (if (or (>= (count history) 19) (> n (infra/cfg :agent :history-chars))) history
            (recur (conj history msg) n (next remaining))))
      history)))

(defn respond! [session user-id text instructions tools status-cb trace]
  (let [dialogue (str user-id "-" (System/currentTimeMillis))
        start (System/nanoTime)
        messages (conj (into [(message "system" instructions)]
                             (recent-history (get @session "messages")))
                       (message "user" text))]
    (u/log ::agent.turn.start :trace-id trace :dialogue-id dialogue :text-len (count text))
    (observe/record! {:type :msg-in :trace-id trace :dialogue-id dialogue :user user-id})
    (try
      (let [result (graph/run! {:messages messages :tools tools
                                :model (infra/cfg :models (infra/cfg :agent :model))
                                :max-turns (infra/cfg :agent :tool-rounds) :status-cb status-cb
                                :trace-id trace :dialogue-id dialogue})
            ms (quot (- (System/nanoTime) start) 1000000)]
        (observe/record! {:type :msg-out :trace-id trace :dialogue-id dialogue
                          :total-elapsed ms :text-len (count (:content result))})
        (u/log ::agent.turn.end :trace-id trace :dialogue-id dialogue :total-elapsed-ms ms)
        result)
      (catch InterruptedException e
        (.interrupt (Thread/currentThread))
        (throw e))
      (catch Exception e
        (u/log ::agent.turn.error :trace-id trace :dialogue-id dialogue
               :error-class (.getName (class e)))
        {:turn-status :unavailable}))))
