(ns tapalakbot.result-delivery
  "Owned result controls and lossless native Rich Message delivery."
   (:require
    [clj-harness.telegram :as tg]
    [clojure.string :as str]
    [clojure.tools.logging :as log]
    [tapalakbot.render :as render]
    [tapalakbot.result-order :as result-order]))

(defn- sort-control-label [mode active?]
  (str (when active? "✓ ") (result-order/mode-label mode)))

(defn results-keyboard
  "Attach cached view controls and the owned alert setup to this result document."
  [cursor-id has-more context]
  (let [active-mode (or (:sort-mode context) result-order/default-mode)
        navigation (cond-> []
                     (and cursor-id (:has-back context))
                     (conj {"text" "Назад" "callback_data" (str "back:" cursor-id)})
                     (and has-more cursor-id)
                     (conj {"text" (str "Ещё " render/page-size) "callback_data" (str "page:" cursor-id)}))
        navigation (into navigation
                         (mapcat identity (get-in context [:alert-keyboard "inline_keyboard"])))
        sort-row (when cursor-id
                   (mapv (fn [mode]
                           {"text" (sort-control-label mode (= mode active-mode))
                            "callback_data" (str "sort:" (name mode) ":" cursor-id)})
                         (cond-> [:price-asc :price-desc :relevance]
                           (some :recommendation (:cards context)) (conj :recommended))))
        rows (cond-> []
               (seq navigation) (conj navigation)
               (seq sort-row) (conj sort-row))]
    (when (seq rows) {"inline_keyboard" rows})))

(defn- confirmed-message? [result]
  (let [message (get result "result" result)]
    (and (map? result) (not= false (get result "ok"))
         (map? message) (some? (get message "message_id")))))

(defn- attempt [kind f]
  (try
    (let [result (f)]
      (when (if (sequential? result)
              (and (seq result) (every? confirmed-message? result))
              (confirmed-message? result))
        result))
    (catch Exception e
      (log/warn :result-delivery-failed :kind kind :class (.getName (class e)))
      nil)))

(defn- legacy-cards [cards]
  (str/join
   "\n\n"
   (map-indexed
    (fn [index card]
      (str "<b>" (or (:result-index card) (inc index)) ".</b> "
           (render/render-card card)))
    cards)))

 (defn send-reply!
   "Send source-owned cards with controls, falling back to legacy HTML.
    Send analysis separately only when there are no cards."
   [chat-id {:keys [intro cards selection collection sort-mode pool-count]}
    {:keys [keyboard thread-id]}]
   (let [card-opts {:selection selection
                    :collection collection
                    :sort-mode sort-mode
                    :pool-count pool-count}]
     (when (and (empty? cards) (not (str/blank? intro)))
       (or (attempt :markdown
                    #(tg/send-md chat-id intro
                                 :thread-id thread-id))
           (attempt :plain
                    #(tg/send-message chat-id intro :parse-mode nil
                                      :thread-id thread-id))))
     (when (or (seq cards) selection keyboard)
       (let [rich-send (fn []
                         (tg/send-rich-message
                          chat-id :html (render/render-results-rich cards card-opts)
                          :preview false
                          :reply-markup keyboard
                          :thread-id thread-id))]
         (if-let [result (attempt :rich-text rich-send)]
           {:message (get result "result" result) :representation :rich}
           (let [chunks (tg/split-message
                         (if (seq cards) (legacy-cards cards)
                             "Подходящих вариантов не подтверждено."))]
             (when-not (= 1 (count chunks))
               (throw (ex-info "Telegram legacy result exceeds one message" {})))
             (if-let [result (attempt :legacy
                                      #(tg/send-message chat-id (first chunks)
                                                        :parse-mode "HTML" :preview false
                                                        :reply_markup keyboard :thread-id thread-id))]
               {:message (get result "result" result) :representation :legacy}
               (throw (ex-info "Telegram result delivery unavailable" {})))))))))

(defn legacy-page [cards]
  (let [chunks (tg/split-message (legacy-cards cards))]
    (when (= 1 (count chunks)) (first chunks))))
