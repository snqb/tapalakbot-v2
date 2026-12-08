(ns tapalakbot.result-delivery
  "Owned result controls and lossless native Rich Message delivery."
  (:require
   [cheshire.core :as json]
   [clj-harness.telegram :as tg]
   [clojure.string :as str]
   [clojure.tools.logging :as log]
   [tapalakbot.result-order :as result-order]
   [tapalakbot.result-pages :as pages])
  (:import [java.net URI]
           [java.net.http HttpClient HttpClient$Version HttpRequest
            HttpRequest$BodyPublishers HttpResponse$BodyHandlers]
           [java.time Duration]))

(defn- button [text data]
  {"text" text "callback_data" data})

(defn- sort-rows [cursor-id {:keys [cards sort-mode]}]
  (let [active-mode (or sort-mode result-order/default-mode)
        option (fn [mode]
                 (button (str (when (= mode active-mode) "✓ ") (result-order/mode-label mode))
                         (str "sort:" (name mode) ":" cursor-id)))]
    [[(option :price-asc) (option :price-desc)]
     (cond-> [(option :relevance)]
       (some :recommendation cards) (conj (option :recommended)))]))

(defn results-keyboard
  "Attach only available page directions, sorting and the owned alert setup."
  [cursor-id context]
  (let [menu? (and cursor-id (:sort-menu? context))
        navigation (cond-> []
                     (and cursor-id (:has-back? context))
                     (conj (button "← Назад" (str "back:" cursor-id)))
                     (and cursor-id (:has-next? context))
                     (conj (button "Дальше →" (str "page:" cursor-id))))
        actions (into (cond-> []
                        cursor-id
                        (conj (if menu?
                                (button "Свернуть" (str "order-close:" cursor-id))
                                (button "Порядок" (str "order:" cursor-id)))))
                      (mapcat identity) (get-in context [:alert-keyboard "inline_keyboard"]))
        rows (cond-> []
               (seq navigation) (conj navigation)
               (seq actions) (conj actions)
               menu? (into (sort-rows cursor-id context)))]
    (when (seq rows) {"inline_keyboard" rows})))

(defonce ^:private client
  (-> (HttpClient/newBuilder) (.version HttpClient$Version/HTTP_1_1)
      (.connectTimeout (Duration/ofSeconds 10)) .build))

(defn- credentials []
  {:token (or (System/getenv "BOT_TOKEN") (System/getenv "TG_TOK"))
   :proxy (some-> (System/getenv "TELEGRAM_PROXY_URL") str/trim not-empty
                  (str/replace #"/+$" ""))})

(defn- send-request [request]
  (.send client request (HttpResponse$BodyHandlers/ofString)))

(defn send-rich!
  "Send once, retaining explicit Telegram rejection separately from an unknown outcome."
  [chat-id html keyboard thread-id]
  (let [{:keys [token proxy]} (credentials)]
    (if (str/blank? token)
      nil
      (let [url (if proxy (str proxy "/sendRichMessage")
                    (str "https://api.telegram.org/bot" token "/sendRichMessage"))
            body (cond-> {"chat_id" (str chat-id) "rich_message" {"html" html
                                                                    "skip_entity_detection" false}}
                   keyboard (assoc "reply_markup" keyboard)
                   thread-id (assoc "message_thread_id" thread-id))
            builder (doto (HttpRequest/newBuilder (URI/create url))
                      (.timeout (Duration/ofSeconds 65))
                      (.header "Content-Type" "application/json"))
            _ (when proxy (.header builder "Authorization" (str "Bearer " token)))
            request (-> builder (.POST (HttpRequest$BodyPublishers/ofString
                                        (json/generate-string body))) .build)
            response (send-request request)
            status (.statusCode response)
            data (try (json/parse-string (.body response)) (catch Exception _ nil))]
        (if (and (< status 500) (map? data))
          data
          nil)))))

(defn- attempt [kind f]
  (try
    (let [result (f)
          message (get result "result" result)]
      (cond
        (and (map? result) (not= false (get result "ok"))
             (map? message) (some? (get message "message_id")))
        {:status :confirmed :message message}
        (and (map? result) (false? (get result "ok"))) {:status :rejected}
        :else {:status :unknown}))
    (catch Exception e
      (log/warn :result-delivery-failed :kind kind :class (.getName (class e)))
      {:status :unknown})))

(defn send-reply!
  "Deliver one page; the cached group owns the remainder.
   Confirm a document only after Telegram returns its message identity."
  [chat-id {:keys [intro cards selection] :as reply}
   {:keys [keyboard thread-id on-delivered cursor-id context]}]
  (let [cards (vec cards)
        opts (merge (select-keys reply [:selection :collection :sort-mode :pool-count])
                    context)]
    (when (and (empty? cards) (not (str/blank? intro)))
      (attempt :markdown #(tg/send-md chat-id intro :thread-id thread-id)))
    (if-not (or (seq cards) selection keyboard (:alert-keyboard context))
      {:documents [] :complete? true}
      (loop [representation :rich]
        (let [{:keys [content next-offset] :as page} (pages/page cards representation opts 0)
              controls (or (results-keyboard
                            cursor-id (assoc opts :has-back? false
                                                  :has-next? (< next-offset (count cards))))
                           keyboard)
              outcome (if (= representation :rich)
                        (attempt :rich-text
                                 #(send-rich! chat-id content controls thread-id))
                        (attempt :legacy
                                 #(tg/send-message chat-id content :parse-mode "HTML" :preview false
                                                   :reply_markup controls :thread-id thread-id)))]
          (cond
            (= :confirmed (:status outcome))
            (let [document (assoc page :message (:message outcome))]
              (when on-delivered (on-delivered document))
              {:documents [document] :complete? true
               :message (:message document) :representation representation})

            (and (= :rich representation) (= :rejected (:status outcome)))
            (recur :legacy)

            :else {:documents [] :complete? false :status (:status outcome)}))))))
