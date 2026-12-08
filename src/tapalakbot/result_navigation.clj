(ns tapalakbot.result-navigation
  "Transactional, message-bound navigation of a cached result document."
  (:require [clj-harness.telegram :as tg]
            [tapalakbot.bot-state :as state]
            [tapalakbot.core :as core]
            [tapalakbot.render :as render]
            [tapalakbot.result-delivery :as delivery]
            [tapalakbot.result-edit :as edit]
            [tapalakbot.result-store :as store]))

(defn- publish-sorted! [owner chat-id thread-id view]
  (let [{:keys [cursor-id pool context total]} view
        delivered (atom [])]
    (store/clear-numbered-ads! owner)
    (core/remember-view! owner [])
    (try
      (delivery/send-reply!
       chat-id {:cards pool :selection (:selection context) :collection (:collection context)
                :sort-mode (:sort-mode context) :pool-count total}
       {:thread-id thread-id
        :keyboard (delivery/results-keyboard cursor-id context)
        :on-delivered
        (fn [{:keys [message representation cards]}]
          (store/bind-result-message! owner cursor-id (get message "message_id")
                                      representation cards)
          (swap! delivered into cards)
          (store/cache-ads! owner @delivered)
          (core/remember-view! owner @delivered))})
      (catch Exception _ {:complete? false})
      (finally (store/complete-result-delivery! owner cursor-id)))))

(defn handle-callback!
  [{:keys [callback-id data chat-id msg-id thread-id] :as message}]
  (let [[_ kind cursor] (re-matches #"(page|back|order|order-close):([A-Za-z0-9]+)" data)
        [_ mode sort-cursor] (re-matches #"sort:(price-asc|price-desc|relevance|recommended):([A-Za-z0-9]+)" data)]
    (when (or kind mode)
      (let [owner (state/conversation-id message)
            action (if mode {:sort (keyword mode)}
                       (case kind "back" :back "order" :sort-menu
                             "order-close" :sort-close :next))
            cursor-id (or cursor sort-cursor)
            reconciled (store/reconcile-result-view! owner cursor-id msg-id)
            _ (when (and reconciled (:sort (:action reconciled)))
                (store/cache-ads! owner (:pool reconciled))
                (core/remember-view! owner (:cards reconciled)))
            view (store/prepare-result-view! owner cursor-id msg-id action)]
        (if-not view
          (tg/answer-callback-query callback-id :show-alert true
                                    :text "Эта выдача устарела. Откройте последний список вариантов или повторите поиск.")
          (let [{:keys [cards context cursor-id representation total]} view
                keyboard (delivery/results-keyboard cursor-id context)
                content (when-not (:multi? view)
                          (try
                            (if (= representation :rich)
                              (render/render-results-rich cards (assoc context :pool-count total))
                              (delivery/legacy-page cards))
                            (catch Exception _ nil)))
                publish? (and (:sort action) (or (:multi? view) (nil? content)))
                view (if publish?
                       (update view :next-state assoc :documents {} :delivering? true)
                       view)]
            (if publish?
              (if (store/finish-result-view! view true)
                (let [result (publish-sorted! owner chat-id thread-id view)]
                  (if (:complete? result)
                    (tg/answer-callback-query callback-id)
                    (tg/answer-callback-query callback-id :show-alert true
                                              :text "Удалось отправить не все варианты. Повторите поиск.")))
                (tg/answer-callback-query callback-id :show-alert true
                                          :text "Эта выдача устарела."))
              (let [outcome (if content
                              (try (edit/edit-message! chat-id msg-id representation content keyboard)
                                   (catch Exception _ :unknown))
                              :rejected)]
                (if (store/finish-result-view! view
                                               (case outcome :confirmed true :unknown :unknown false))
                  (do (when (:sort action)
                        (store/cache-ads! owner (:pool view))
                        (core/remember-view! owner cards))
                      (tg/answer-callback-query callback-id))
                  (do
                    (when (and (= :unknown outcome) (:sort action))
                      (store/clear-numbered-ads! owner)
                      (core/remember-view! owner []))
                    (tg/answer-callback-query callback-id :show-alert true
                                              :text "Не удалось обновить список. Попробуйте ещё раз.")))))))
        true))))
