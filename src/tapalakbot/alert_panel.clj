(ns tapalakbot.alert-panel
  "One editable Telegram text message, separate from the result document."
  (:require [clj-harness.telegram :as tg]
            [tapalakbot.locations :as locations]
            [tapalakbot.render :as render]
            [tapalakbot.render-advice :as advice]))

(defn- city-name [city-id]
  (if (nil? city-id) "Весь Кыргызстан"
      (or (some #(when (= (str city-id) (str (:id %))) (:name %)) locations/cities)
          (str "Город Lalafo #" city-id))))

(defn- budget-label [{:keys [price-min price-max budget-currency] :as spec}]
  (let [lo (some-> price-min render/format-price)
        hi (some-> price-max render/format-price)
        currency (if (contains? spec :budget-currency) budget-currency "KGS")
        unit (case currency "KGS" "сом" "USD" "$"
                   (if (string? currency) (tg/escape-html currency) "валюта неизвестна"))]
    (cond (and lo hi) (str lo "–" hi " " unit)
          lo (str "от " lo " " unit) hi (str "до " hi " " unit)
          :else "без ограничений")))

(defn- frequency [hours]
  (case hours 24 "раз в день" 72 "раз в три дня" 1 "раз в час" (str "раз в " hours " ч")))

(defn conditions [{:keys [title city-id notify-interval] :as spec}]
  (str "Где искать: " (tg/escape-html (city-name city-id)) "\n"
       "Цена товара: <b>" (budget-label spec) "</b>\n"
       "Проверять: " (frequency notify-interval) "\n\n"
       "Исходный запрос: «" (tg/escape-html (advice/excerpt title 450)) "»"))

(defn view [{:keys [spec step token error?]}]
  (let [btn (fn [label action] [label (str "alert:" action ":" token)])
        btn-cancel (btn "Отмена" "cancel")
        back (btn "Назад" "back")
        interval (:notify-interval spec)
        choice (fn [n] (btn (str (when (= interval n) "✓ ") n " ч") (str n)))]
    (case step
      :review
      [(str "<b>Настройка уведомлений</b>\n\n" (conditions spec))
       (tg/inline-keyboard [(choice 3) (choice 24) (choice 72)]
                           [(btn "Другой интервал" "hours") (btn "Изменить бюджет" "budget")]
                           [(btn "Включить уведомления" "enable") btn-cancel])]
      :hours
      [(str "<b>Как часто проверять?</b>\n"
            (when error? "Такой интервал не подходит. ")
            "Напишите число часов от 1 до 720. Например: 12.")
       (tg/inline-keyboard [back btn-cancel])]
      :budget
      [(str "<b>Какие цены отслеживать?</b>\n"
            (when error? "Не удалось прочитать цену. ")
            "Напишите цену: «до 20 000 сом», «до 400 $», «от 5 000» или «5 000–20 000». Без валюты сохраняется текущая.")
       (tg/inline-keyboard [(btn "Без ограничений" "any")] [back btn-cancel])])))

(defn show! [{:keys [chat-id thread-id]} message-id [text keyboard]]
  (if message-id
    (tg/edit-message chat-id message-id text :preview false :reply_markup keyboard :thread-id thread-id)
    (tg/send-message chat-id text :preview false :reply_markup keyboard :thread-id thread-id)))
