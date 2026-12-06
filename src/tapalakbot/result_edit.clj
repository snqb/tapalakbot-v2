(ns tapalakbot.result-edit
  "The Bot API edit operation missing from the pinned Rich helper."
  (:require [cheshire.core :as json]
            [clojure.string :as str]
            [clojure.tools.logging :as log])
  (:import [java.net URI]
           [java.net.http HttpClient HttpClient$Version HttpRequest
            HttpRequest$BodyPublishers HttpResponse$BodyHandlers]
           [java.time Duration]))

(defn- credentials []
  {:token (or (System/getenv "BOT_TOKEN") (System/getenv "TG_TOK"))
   :proxy (some-> (System/getenv "TELEGRAM_PROXY_URL") str/trim not-empty
                  (str/replace #"/+$" ""))})

(defonce ^:private client
  (-> (HttpClient/newBuilder) (.version HttpClient$Version/HTTP_1_1)
      (.connectTimeout (Duration/ofSeconds 10)) .build))

(defn- send-request [request]
  (.send client request (HttpResponse$BodyHandlers/ofString)))

(defn edit-message!
  [chat-id message-id representation content keyboard]
  (let [{:keys [token proxy]} (credentials)]
    (if-not (and (not (str/blank? token)) content)
      :rejected
      (let [url (if proxy (str proxy "/editMessageText")
                    (str "https://api.telegram.org/bot" token "/editMessageText"))
            body (cond-> {"chat_id" chat-id "message_id" message-id
                          "reply_markup" keyboard}
                   (= representation :rich) (assoc "rich_message" {"html" content})
                   (= representation :legacy) (assoc "text" content "parse_mode" "HTML"
                                                      "link_preview_options" {"is_disabled" true}))
            builder (doto (HttpRequest/newBuilder (URI/create url))
                      (.timeout (Duration/ofSeconds 20))
                      (.header "Content-Type" "application/json"))
            _ (when proxy (.header builder "Authorization" (str "Bearer " token)))
            request (-> builder (.POST (HttpRequest$BodyPublishers/ofString
                                        (json/generate-string body))) .build)]
        (try
          (let [response (send-request request)
                status (.statusCode response)
                data (try (json/parse-string (.body response)) (catch Exception _ nil))
                outcome (cond
                          (and (< status 400) (true? (get data "ok"))
                               (= message-id (get-in data ["result" "message_id"]))) :confirmed
                          ;; An identical retry after a lost response is already
                          ;; applied, including its revisioned keyboard.
                          (and (= status 400) (false? (get data "ok"))
                               (str/starts-with? (str (get data "description"))
                                                 "Bad Request: message is not modified")) :confirmed
                          (and (< status 500) (false? (get data "ok"))) :rejected
                          :else :unknown)]
            (when-not (= :confirmed outcome)
              (log/warn :result-edit-failed :status status :outcome outcome))
            outcome)
          (catch Exception e
            (log/warn :result-edit-failed :class (.getName (class e)) :outcome :unknown)
            :unknown))))))
