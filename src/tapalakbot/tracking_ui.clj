(ns tapalakbot.tracking-ui
  "Telegram controls for the same owned subscriptions exposed to the agent."
  (:require [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [tapalakbot.alert-draft :as draft]
            [tapalakbot.alert-panel :as panel]
            [tapalakbot.bot-state :as state]
            [tapalakbot.core :as core]
            [tapalakbot.tracking :as tracking]))

(defn- owner [message]
  {:id (state/conversation-id message)
   :chat-id (:chat-id message) :thread-id (:thread-id message)})

(defn- send! [{:keys [chat-id thread-id]} html keyboard]
  (tg/send-rich-message chat-id :html html
                        :reply-markup keyboard :thread-id thread-id))

(defn- list-button []
  (tg/inline-keyboard [["Подписки в этой беседе" {:callback_data "track_list"}]]))

(defn context-button [owner-id request]
  (when (and (seq (:user-want request)) (seq (:queries request)))
    (let [spec {:title (:user-want request) :task-id (:task-id request)
                :queries (:queries request) :notify-interval 24
                :price-min (:price-min request) :price-max (:price-max request)
                :budget-currency (if (contains? request :budget-currency) (:budget-currency request) "KGS")
                :city-id (:city-id request) :excluded-ids (:excluded-ids request)
                :seed-ids (:pool-ids request)}
          token (state/cache-track-query! owner-id (merge spec (select-keys request [:rental-category])))]
      (tg/inline-keyboard
       [["🔔" (str "track_quick:" token)]]))))

(defn- saved-conditions [track]
  (panel/conditions {:title (:title track) :city-id (:city_id track)
                     :price-min (:price_min track) :price-max (:price_max track)
                     :budget-currency (if (contains? track :budget_currency) (:budget_currency track) "KGS")
                     :notify-interval (:notify_interval track)}))

(defn- summary [track]
  (str "<b>#" (:id track) " · " (if (= 1 (:enabled track)) "Включено" "На паузе") "</b>\n"
       (saved-conditions track)))

(defn show-list! [message]
  (let [{:keys [status tracks]} (tracking/manage! (owner message) :list {})]
    (cond
      (not= :ok status) (send! message "Не удалось загрузить отслеживание." nil)
      (empty? tracks) (send! message "В этой беседе нет подписок. Напишите, за каким товаром следить, или сначала найдите варианты." nil)
      :else
      (send! message
             (str "<b>Отслеживание в этой беседе</b>\n\n"
                  (str/join "\n\n" (map summary tracks)))
             (apply tg/inline-keyboard
                    (mapv (fn [track]
                            (let [id (:id track)]
                              [[(str "⚙ #" id) {:callback_data (str "track_settings:" id)}]
                               [(str (if (= 1 (:enabled track)) "⏸ Пауза #" "▶ Продолжить #") id)
                                {:callback_data (str (if (= 1 (:enabled track)) "track_pause:" "track_resume:") id)}]
                               [(str "Остановить #" id) {:callback_data (str "track_del_ask:" id)}]]))
                          tracks))))))

(defn- owned-track [destination id]
  (some #(when (= id (:id %)) %) (:tracks (tracking/manage! destination :list {}))))

(defn- show-settings! [message track]
  (let [id (:id track)]
    (send! message (str (summary track) "\n\nЧастоту можно менять и обычным сообщением.")
           (tg/inline-keyboard
            [["Каждые 3 часа" {:callback_data (str "track_set_freq:" id ":3")}]
             ["Каждые 24 часа" {:callback_data (str "track_set_freq:" id ":24")}]
             ["Каждые 72 часа" {:callback_data (str "track_set_freq:" id ":72")}]
             ["← Подписки" {:callback_data "track_list"}]]))))

(defn- report! [message result]
  (core/remember-tracking! (state/conversation-id message) result)
  (let [text (case (:status result)
             :created (str "<b>Уведомления включены.</b> Новые объявления придут сюда.\n\n"
                           (saved-conditions (:track result)))
             :existing (str "<b>Уведомления уже включены.</b>\n\n" (saved-conditions (:track result)))
             :updated (str "Фильтр обновлён.\n\n" (summary (:track result)))
             :paused "Отслеживание на паузе. Уведомления не отправляются."
             :resumed "Отслеживание возобновлено."
             :stopped "Отслеживание остановлено и удалено."
             :not-found "Подписка не найдена в этой беседе."
             "Не удалось сохранить изменение отслеживания.")]
    (if-let [panel-id (:alert-panel-id message)]
      (panel/show! message panel-id [text (list-button)])
      (send! message text (list-button)))))

(defn clear-draft! [owner-id] (draft/clear! owner-id))

(defn handle-message!
  "Only intercept ordinary text while this sender in this topic is editing a field."
  [{:keys [text] :as message}]
  (let [id (state/conversation-id message)
        {:keys [step token]} (draft/current id)]
    (when (and (#{:hours :budget} step) (not (str/blank? text))
               (not (str/starts-with? text "/")))
      (let [fields (draft/input step text)]
        (when-let [next-draft (draft/change! id token
                                #(if fields
                                   (-> % (update :spec merge fields)
                                       (assoc :step :review) (dissoc :error?))
                                   (assoc % :error? true)))]
          (panel/show! message (:panel-id next-draft) (panel/view next-draft))
          true)))))

(def ^:private allowed-actions
  {:review #{"hours" "budget" "3" "24" "72" "enable" "cancel"}
   :budget #{"any" "back" "cancel"}
   :hours #{"back" "cancel"}})

(defn- edit-draft [d action panel-id]
  (let [d (-> d (assoc :panel-id panel-id :step :review) (dissoc :error?))]
    (case action
      ("enable" "cancel") nil
      ("hours" "budget") (assoc d :step (keyword action))
      "any" (update d :spec assoc :price-min nil :price-max nil)
      "back" d
      (assoc-in d [:spec :notify-interval] (parse-long action)))))

(defn- enable! [destination spec]
  (let [{:keys [track status] :as result} (tracking/manage! destination :create spec)]
    ;; An existing active search is matched by filters, not interval. Honor the
    ;; schedule the user just confirmed without creating a second subscription.
    (if (and (= :existing status) (not= (:notify-interval spec) (:notify_interval track)))
      (let [updated (tracking/manage! destination :update
                                      {:id (:id track) :notify-interval (:notify-interval spec)})]
        (if (= :updated (:status updated)) (assoc updated :status :existing) updated))
      result)))

(defn- alert-action! [{:keys [callback-id msg-id] :as message} destination action token]
  (let [id (:id destination)
        current (draft/current id)
        result (when (and (= token (:token current))
                          (contains? (allowed-actions (:step current)) action))
                 (draft/change! id token #(edit-draft % action msg-id)))]
    (if-not result
      (tg/answer-callback-query callback-id :text "Эта настройка уже закрыта. Нажмите колокольчик в выдаче.")
      (do
        (tg/answer-callback-query callback-id)
        (case action
          "enable" (let [spec (:spec result)]
                     (report! (assoc message :alert-panel-id msg-id)
                              (assoc (enable! destination spec)
                                     :origin-task-id (:task-id spec) :origin-spec spec)))
          "cancel" (panel/show! message msg-id ["Настройка отменена." nil])
          (panel/show! message msg-id (panel/view result)))))))

(defn handle-callback!
  "Return true only for tracking callbacks; every action checks the current destination."
  [{:keys [data callback-id] :as message}]
  (let [quick (re-matches #"track_quick:(.+)" data)
        alert (re-matches #"alert:([a-z0-9]+):([a-z0-9-]+)" data)
        operation (re-matches #"(track_info|track_settings|track_freq|track_set_freq|track_pause|track_resume|track_del_ask|track_del_yes):(\d+)(?::(\d+))?" data)]
    (when (or (= data "track_list") quick alert operation)
      (when-not (or alert quick) (tg/answer-callback-query callback-id))
      (let [destination (owner message)]
        (cond
          (= data "track_list") (show-list! message)
          alert (alert-action! message destination (second alert) (nth alert 2))
          quick
          (if-let [spec (state/track-query (:id destination) (second quick))]
            (do (tg/answer-callback-query callback-id)
                (panel/show! message nil (panel/view (draft/open! (:id destination) spec))))
            (tg/answer-callback-query callback-id :text "Эта кнопка недоступна. Откройте свой последний поиск."))
          :else
          (let [[_ action id interval] operation
                id (Long/parseLong id)
                track (owned-track destination id)]
            (if-not track
              (send! message "Подписка не найдена в этой беседе." nil)
              (case action
                ("track_info" "track_settings" "track_freq") (show-settings! message track)
                "track_del_ask"
                (send! message (str "Остановить отслеживание?\n\n" (tg/escape-html (:title track)))
                       (tg/inline-keyboard
                        [["Да, остановить" {:callback_data (str "track_del_yes:" id)}]
                         ["← Назад" {:callback_data "track_list"}]]))
                (report! message
                         (tracking/manage! destination
                                           (case action
                                             "track_pause" :pause "track_resume" :resume
                                             "track_del_yes" :stop :update)
                                           (cond-> {:id id}
                                             interval (assoc :notify-interval (Long/parseLong interval))))))))))
      true)))
