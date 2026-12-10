(ns tapalakbot.catalog-delivery-test
  (:require [cheshire.core :as json]
            [clj-harness.core :as harness]
            [clj-harness.infra :as infra]
            [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [clojure.test :refer [deftest is]]
            [tapalakbot.agent-model :as model]
            [tapalakbot.agent-turn :as turn]
            [tapalakbot.bot-state :as state]
            [tapalakbot.conversation :as buying]
            [tapalakbot.core :as core]
            [tapalakbot.jev :as jev]
            [tapalakbot.lalafo :as lalafo]
            [tapalakbot.lalafo-params :as params]
            [tapalakbot.result-delivery :as delivery]
            [tapalakbot.result-store :as store]
            [tapalakbot.telegram-conversation :as telegram]
            [tapalakbot.tracking :as tracking])
  (:import [com.sun.net.httpserver HttpHandler HttpServer]
           [java.io File]
           [java.net InetSocketAddress]))

(defn- search-sse []
  (let [args {:user_want "робот-пылесос для влажной уборки" :queries ["робот пылесос"]
              :compare_by ["Мощность"]
              :price_min nil :price_max nil :city_id nil :new_request true}
        delta {:role "assistant" :content "непроверенный черновик"
               :tool_calls [{:index 0 :id "catalog-1" :type "function"
                             :function {:name "search" :arguments (json/generate-string args)}}]}]
    (str "data: " (json/generate-string
                   {:id "reply-1" :object "chat.completion.chunk" :created 1
                    :model "google/gemini-3.5-flash"
                    :choices [{:index 0 :delta delta :finish_reason "tool_calls"}]})
         "\n\ndata: [DONE]\n\n")))

(deftest one-streamed-tool-call-delivers-both-groups-and-restores-their-confirmed-view
  (let [server (HttpServer/create (InetSocketAddress. "127.0.0.1" 0) 0)
        db (File/createTempFile "catalog-delivery-" ".db")
        requests (atom []) sent (atom [])
        message {:chat-id -402 :user-id 11 :thread-id 17 :text "ищу робота пылесоса"}
        owner (state/conversation-id message)]
    (.createContext server "/api/v1/chat/completions"
                    (reify HttpHandler
                      (handle [_ exchange]
                        (swap! requests conj (json/parse-string (slurp (.getRequestBody exchange))))
                        (let [bytes (.getBytes (search-sse) "UTF-8")]
                          (.set (.getResponseHeaders exchange) "Content-Type" "text/event-stream")
                          (.sendResponseHeaders exchange 200 (count bytes))
                          (with-open [out (.getResponseBody exchange)] (.write out bytes))))))
    (.start server)
    (try
      (with-redefs [model/base-url (constantly (str "http://127.0.0.1:" (.getPort (.getAddress server)) "/api/v1"))
                    infra/read-api-key (constantly "loopback-token")
                    core/tapalakbot (delay (turn/session-store (.getPath db)))
                    store/ad-cache (atom {}) store/result-pools (atom {}) state/user-state (atom {})
                    tracking/manage! (fn [_ action _] (is (= :list action)) {:status :ok :tracks []})
                    lalafo/get-json (constantly {"items" [{"id" "1" "title" "Робот Alpha" "price" 2900 "currency" "KGS"
                                                            "params" {"Мощность" "45 Вт"}
                                                            "url" "https://lalafo.kg/fixture/alpha"}
                                                           {"id" "2" "title" "Робот Beta" "price" 3200 "currency" "KGS"
                                                            "url" "https://lalafo.kg/fixture/beta"}]})
                    params/fetch-params (fn [ids _]
                                          (is (= ["2"] ids))
                                          {:params-by-id {"2" [{"name" "Мощность" "value" "60 Вт"}]}})
                    jev/select-cards (fn [query [direct possible] _]
                                       (is (str/includes? query (:text message)))
                                       (is (not (str/includes? query "влажной")))
                                       (is (nil? (:comparison-params possible)))
                                       {:cards [(assoc direct :decision {:fit :direct})
                                                (assoc possible :decision {:fit :possible :condition :unknown})]
                                        :selection {:input-count 2 :accepted-count 1 :uncertain-count 1}})
                    tg/send-message (constantly {"message_id" 5}) tg/edit-message (constantly nil)
                    tg/delete-message (constantly nil) tg/edit-forum-topic (constantly nil)
                    delivery/send-rich! (fn [chat html _ topic]
                                          (swap! sent conj [chat topic html])
                                          {"message_id" (+ 5 (count @sent))})]
        (telegram/handle-message! message)
        (is (= 1 (count @requests)))
        (is (= true (get (first @requests) "stream")))
        (is (= [[-402 17] [-402 17]] (mapv #(subvec % 0 2) @sent)))
        (is (str/includes? (last (first @sent)) "45 Вт"))
        (is (str/includes? (last (second @sent)) "60 Вт"))
        (let [[direct possible] (mapv #(str/replace (last %) "\u202f" " ") @sent)]
          (is (every? #(str/includes? (or direct "") %) ["Подходят под запрос" "https://lalafo.kg/fixture/alpha" "2 900"]))
          (is (every? #(str/includes? (or possible "") %) ["С оговорками" "https://lalafo.kg/fixture/beta" "3 200" "Состояние не указано"]))
          (is (not (str/includes? (str @sent) "непроверенный черновик")))))
      (let [fresh (turn/session-store (.getPath db))
            session (harness/get-or-create-session fresh owner)
            other (harness/get-or-create-session fresh (state/conversation-id (assoc message :thread-id 18)))
            task (buying/current session)]
        (is (= (:text message) (:user-want task)))
        (is (= ["мощность"] (mapv str/lower-case (:compare-by task))))
        (is (= [[1 "1"] [2 "2"]] (mapv (juxt :number :id) (:shown-cards task))))
        (is (= ["user" "assistant"] (mapv #(get % "role") (get @session "messages"))))
        (is (not (str/includes? (pr-str @session) "непроверенный черновик")))
        (is (nil? (buying/current other))))
      (finally (.stop server 0) (.delete db)))))
