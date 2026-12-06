(ns tapalakbot.result-navigation
  "Transactional, message-bound navigation of a cached result document."
  (:require [clj-harness.telegram :as tg]
            [tapalakbot.bot-state :as state]
            [tapalakbot.core :as core]
            [tapalakbot.render :as render]
            [tapalakbot.result-delivery :as delivery]
            [tapalakbot.result-edit :as edit]
            [tapalakbot.result-store :as store]))

(defn handle-callback!
  [{:keys [callback-id data chat-id msg-id] :as message}]
  (let [[_ kind cursor] (re-matches #"(page|back|order|order-close):([A-Za-z0-9]+)" data)
        [_ mode sort-cursor] (re-matches #"sort:(price-asc|price-desc|relevance|recommended):([A-Za-z0-9]+)" data)]
    (when (or kind mode)
      (let [owner (state/conversation-id message)
            action (if mode {:sort (keyword mode)}
                       (case kind "back" :back "order" :sort-menu
                             "order-close" :sort-close :next))
            cursor-id (or cursor sort-cursor)
            reconciled (store/reconcile-result-view! owner cursor-id msg-id)
            _ (when (and reconciled (not (#{:sort-menu :sort-close} (:action reconciled))))
                (store/cache-ads! owner (:pool reconciled))
                (core/remember-view! owner (:cards reconciled)))
            page (store/prepare-result-view! owner cursor-id msg-id action)]
        (if-not page
          (tg/answer-callback-query callback-id :show-alert true
                                    :text "Эта выдача устарела. Откройте последний список вариантов или повторите поиск.")
          (let [{:keys [cards pool context cursor-id has-more has-back representation total]} page
                context (assoc context :has-back has-back)
                keyboard (delivery/results-keyboard cursor-id has-more context)
                content (try
                          (if (= representation :rich)
                            (render/render-results-rich cards (assoc context :pool-count total))
                            (delivery/legacy-page cards))
                          (catch Exception _ nil))
                outcome (if content
                          (try (edit/edit-message! chat-id msg-id representation content keyboard)
                               (catch Exception _ :unknown))
                          :rejected)]
            (if (store/finish-result-view! page
                                           (case outcome :confirmed true :unknown :unknown false))
              (do (when-not (#{:sort-menu :sort-close} action)
                    (store/cache-ads! owner pool)
                    (core/remember-view! owner cards))
                  (tg/answer-callback-query callback-id))
              (do
                (when (and (= :unknown outcome) (not (#{:sort-menu :sort-close} action)))
                  (store/clear-numbered-ads! owner)
                  (core/remember-view! owner []))
                (tg/answer-callback-query callback-id :show-alert true
                                          :text "Не удалось обновить список. Попробуйте ещё раз.")))))
        true))))
