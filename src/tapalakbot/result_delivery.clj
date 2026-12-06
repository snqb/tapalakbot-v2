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
                     (and has-more cursor-id)
                     (conj {"text" "Ещё объявления" "callback_data" (str "page:" cursor-id)}))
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

(defn- attempt [kind f]
  (try
    (let [result (f)]
      (when (and result (not= false (get result "ok"))) result))
    (catch Exception e
      (log/warn :result-delivery-failed :kind kind :error (.getMessage e))
      nil)))

(defn- legacy-cards [cards]
  (str/join
   "\n\n"
   (map-indexed
    (fn [index card]
      (str "<b>" (or (:result-index card) (inc index)) ".</b> "
           (render/render-card card)
           (when-let [warnings (seq (get-in card [:decision :warnings]))]
             (str "\n" (render/escape-html (str/join " · " warnings))))))
    cards)))

 (defn send-reply!
   "Send analysis and source-owned cards with controls attached to the card document.
    Failed media retries as text-only Rich HTML, then all cards as legacy HTML."
   [chat-id {:keys [intro cards selection collection sort-mode pool-count]}
    {:keys [keyboard thread-id]}]
   (let [card-opts {:selection selection
                    :collection collection
                    :sort-mode sort-mode
                    :pool-count pool-count}]
     (when-not (str/blank? intro)
       (or (attempt :markdown
                    #(tg/send-md chat-id intro
                                 :thread-id thread-id))
           (attempt :plain
                    #(tg/send-message chat-id intro :parse-mode nil
                                      :thread-id thread-id))))
     (when (or (seq cards) selection keyboard)
       (let [rich-send (fn [images?]
                         (tg/send-rich-message
                          chat-id :html (render/render-results-rich
                                         cards (assoc card-opts :include-images? images?))
                          :preview false
                          :reply-markup keyboard
                          :thread-id thread-id))]
         (or (attempt :rich-media #(rich-send true))
             (attempt :rich-text #(rich-send false))
             (doseq [chunk (tg/split-message
                           (if (seq cards)
                             (legacy-cards cards)
                             "Подходящих вариантов не подтверждено."))]
               (when-not (attempt :legacy
                                 #(tg/send-message chat-id chunk :parse-mode "HTML"
                                                   :preview false :reply_markup keyboard
                                                   :thread-id thread-id))
                 (throw (ex-info "Telegram result delivery unavailable" {})))))))))
