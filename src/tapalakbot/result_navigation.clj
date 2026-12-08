(ns tapalakbot.result-navigation
  "Transactional, message-bound navigation of a cached result document."
  (:require [clj-harness.telegram :as tg]
            [tapalakbot.bot-state :as state]
            [tapalakbot.core :as core]
            [tapalakbot.result-pages :as pages]
            [tapalakbot.result-delivery :as delivery]
            [tapalakbot.result-edit :as edit]
            [tapalakbot.result-store :as store]))


(defn- remember-confirmed! [owner]
  (let [cards (store/confirmed-result-cards owner)]
    (if (seq cards)
      (store/cache-ads! owner cards)
      (store/clear-numbered-ads! owner))
    (core/remember-view! owner cards)))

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
            _ (when reconciled (remember-confirmed! owner))
            view (try (store/prepare-result-view! owner cursor-id msg-id action)
                      (catch Exception _ nil))]
        (if-not view
          (tg/answer-callback-query callback-id :show-alert true
                                    :text "Эта выдача устарела. Откройте последний список вариантов или повторите поиск.")
          (let [{:keys [cards context cursor-id representation content]} view
                keyboard (delivery/results-keyboard cursor-id context)
                outcome (try
                          (let [content (or content (:content (pages/page cards representation context 0)))]
                            (edit/edit-message! chat-id msg-id representation content keyboard))
                          (catch Exception _ :unknown))
                confirmed? (store/finish-result-view! view
                                                     (case outcome :confirmed true :unknown :unknown false))]
            (when (or confirmed? (= :unknown outcome))
              (remember-confirmed! owner))
            (if confirmed?
              (tg/answer-callback-query callback-id)
              (tg/answer-callback-query callback-id :show-alert true
                                        :text "Не удалось обновить список. Попробуйте ещё раз."))))
        true))))
