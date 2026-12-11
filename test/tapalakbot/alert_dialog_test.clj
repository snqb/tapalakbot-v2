(ns tapalakbot.alert-dialog-test
  (:require [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [clojure.test :refer [deftest is]]
            [tapalakbot.alert-draft :as draft]
            [tapalakbot.alert-panel :as panel]
            [tapalakbot.bot-state :as state]
            [tapalakbot.conversation :as conversation]
            [tapalakbot.core :as core]
            [tapalakbot.tracking :as tracking]
            [tapalakbot.tracking-ui :as ui]))

(defn- action [screen op]
  (some #(let [data (get % "callback_data")]
           (when (str/starts-with? data (str "alert:" op ":")) data))
        (mapcat identity (get-in @screen [1 "inline_keyboard"]))))

(deftest only-current-confirmation-can-persist-the-edited-alert
  (let [msg {:chat-id 145 :user-id 15 :thread-id 46 :callback-id "q" :msg-id 199}
        owner (state/conversation-id msg)
        screen (atom nil) saved (atom [])
        request {:task-id "t" :user-want "Стол" :queries ["стол"] :pool-ids [8]}
        bell (get-in (ui/context-button owner request) ["inline_keyboard" 0 0 "callback_data"])
        click #(ui/handle-callback! (assoc msg :data %))]
    (with-redefs [tg/answer-callback-query (fn [& _])
                  panel/show! (fn [_ _ view] (reset! screen view))
                  core/remember-tracking! (fn [& _])
                  tracking/manage! (fn [destination op spec]
                                     (swap! saved conj [destination op spec])
                                     {:status :created :track {:id 11 :enabled 1 :title "Стол" :notify_interval 12}})]
      (click bell)
      (let [original (action screen "enable")]
        (click (action screen "hours"))
        (is (not (ui/handle-message! (assoc msg :user-id 16 :text "12"))))
        (is (ui/handle-message! (assoc msg :text "0")))
        (is (nil? (action screen "enable")))
        (is (ui/handle-message! (assoc msg :text "12")))
        (click original)
        (let [edited (action screen "enable")]
          (click (action screen "cancel"))
          (click edited)
          (is (empty? @saved))
          (is (not (ui/handle-message! (assoc msg :text "12")))))
        (click bell)
        (click (action screen "hours"))
        (ui/handle-message! (assoc msg :text "12"))
        (let [edited (action screen "enable")]
          (click edited)
          (click edited))
        (is (= [[{:id owner :chat-id 145 :thread-id 46} :create
                 {:task-id "t" :queries ["стол"] :title "Стол" :notify-interval 12
                  :price-min nil :price-max nil :budget-currency "KGS" :city-id nil :excluded-ids nil :seed-ids [8]}]] @saved))))))

(deftest confirmation-issued-before-expiry-cannot-be-used-afterwards
  (let [clock (atom 100) owner (str (random-uuid))]
    (with-redefs-fn {#'draft/now #(deref clock)}
      (fn []
        (let [d (draft/open! owner {:title "Стол"})]
          (reset! clock (:expires d))
          (is (nil? (draft/current owner)))
          (is (nil? (draft/change! owner (:token d) (constantly nil)))))))))

(deftest enabling-an-old-search-never-overwrites-a-new-same-title-task
  (let [msg {:chat-id 18 :user-id 18 :thread-id 5 :callback-id "c" :msg-id 499}
        owner (state/conversation-id msg) session (atom {}) screen (atom nil)
        bot (delay {:sessions (atom {owner session})})
        request {:user-want "Стол" :queries ["стол"] :new-request true}]
    (force bot)
    (with-redefs [tg/answer-callback-query (fn [& _])
                  panel/show! (fn [_ _ view] (reset! screen view))
                  core/tapalakbot bot
                  tracking/manage! (fn [_ _ _] {:status :existing
                                                :track {:enabled 1 :id 123 :title "Стол" :notify_interval 24}})]
      (conversation/remember-search! session request {:cards [] :qb-result {:price-max 20000}})
      (let [button (ui/context-button owner (conversation/current session))]
        (ui/handle-callback! (assoc msg :data (get-in button ["inline_keyboard" 0 0 "callback_data"])))
        (conversation/remember-search! session request {:cards [] :qb-result {:price-max 40000}})
        (let [latest (conversation/current session)]
          (ui/handle-callback! (assoc msg :data (action screen "enable")))
          (is (= latest (conversation/current session))))))))
