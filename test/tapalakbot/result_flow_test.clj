(ns tapalakbot.result-flow-test
  (:require [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [clojure.test :refer [deftest is]]
            [tapalakbot.bot :as bot]
            [tapalakbot.core :as t]
            [tapalakbot.telegram-conversation :as conversation]
            [tapalakbot.result-edit :as edit]
            [tapalakbot.result-store :as result-store]))

(deftest initial-results-and-cached-sort-deliver-an-actionable-rich-document
  (let [run conversation/handle-message!
        handle-callback @#'bot/handle-callback
        sent (atom [])
        intros (atom [])
        agent-calls (atom 0)
        edited (atom [])
        pool [{:id :expensive :title "High" :price 300 :currency "KGS"
               :url "https://lalafo.kg/ad/high" :decision {:fit :direct}}
              {:id :cheap :title "Low" :price 100 :currency "KGS"
               :url "https://lalafo.kg/ad/low" :decision {:fit :direct}}
              {:id :review :title "Review" :price 50 :currency "KGS"
               :url "https://lalafo.kg/ad/review" :decision {:fit :possible}}]]
    (with-redefs-fn
      {#'result-store/result-pools (atom {})
       #'result-store/ad-cache (atom {})
       #'t/ask-stream (fn [& _]
                       (swap! agent-calls inc)
                       {:text "Есть варианты. Проверьте состояние."
                        :cards pool :pool pool :query "дорожка" :search-status :ok})
       #'tg/send-message (fn [& _] {"message_id" 1})
       #'tg/send-md (fn [& args] (swap! intros conj args) {"ok" true})
       #'tg/call (fn [method body]
                   (when (= "sendRichMessage" method) (swap! sent conj body))
                   {"ok" true "result" {"message_id" 2}})
       #'tg/edit-message (fn [& _])
       #'edit/edit-message! (fn [chat-id message-id representation html keyboard]
                              (swap! edited conj {:chat-id chat-id :message-id message-id
                                                  :representation representation :html html
                                                  :keyboard keyboard})
                              :confirmed)
       #'t/remember-view! (fn [& _])
       #'tg/delete-message (fn [& _])
       #'conversation/rename-topic! (fn [& _])}
      (fn []
        (run {:chat-id -100 :user-id 42 :thread-id 17 :text "дорожка"})
        (let [document (first @sent)
              html (or (get-in document ["rich_message" "html"]) "")
              buttons (mapcat identity (get-in document ["reply_markup" "inline_keyboard"]))
              order-data (some #(let [data (get % "callback_data" "")]
                                  (when (str/starts-with? data "order:") data))
                               buttons)]
          (is (every? #(str/includes? html (:url %)) pool))
          (is (empty? @intros))
          (is (not (str/includes? html "<img")))
          (is (re-find #"<th\b[^>]*>сом</th>" html))
          (is (= 1 (count (re-seq #"сом" html))))
          (is (< (.indexOf html "https://lalafo.kg/ad/low")
                 (.indexOf html "https://lalafo.kg/ad/high")
                 (.indexOf html "https://lalafo.kg/ad/review")))
          (is (= 17 (get document "message_thread_id")))
          (is (= :cheap (:id (result-store/get-ad "tg-42:-100:17" 1))))
          (is (string? order-data))
          (when order-data
            (handle-callback {:data order-data :callback-id "open"
                              :chat-id -100 :msg-id 2 :user-id 42 :thread-id 17})
            (is (= html (:html (first @edited))))
            (let [sort-data (some #(let [data (get % "callback_data" "")]
                                     (when (str/starts-with? data "sort:price-desc:") data))
                                  (mapcat identity
                                          (get-in (first @edited) [:keyboard "inline_keyboard"])))]
              (is (string? sort-data))
              (when sort-data
                (handle-callback {:data sort-data :callback-id "sort"
                                  :chat-id -100 :msg-id 2 :user-id 42 :thread-id 17})
                (let [sorted (second @edited) sorted-html (:html sorted)]
                  (is (= 2 (:message-id sorted)))
                  (is (= :rich (:representation sorted)))
                  (is (re-find #"<th\b[^>]*>сом</th>" sorted-html))
                  (is (= 1 (count (re-seq #"сом" sorted-html))))
                  (is (< (.indexOf sorted-html "https://lalafo.kg/ad/high")
                         (.indexOf sorted-html "https://lalafo.kg/ad/low")
                         (.indexOf sorted-html "https://lalafo.kg/ad/review")))
                  (is (not-any? #(str/starts-with? (get % "callback_data" "") "sort:")
                                (mapcat identity (get-in sorted [:keyboard "inline_keyboard"]))))
                  (is (= :expensive (:id (result-store/get-ad "tg-42:-100:17" 1))))))))
          (is (= 1 @agent-calls)))))))

(deftest stale-pages-alert-without-disclosing-cards
  (let [handle-callback @#'bot/handle-callback
        answers (atom [])
        edits (atom [])]
    (with-redefs [result-store/result-pools (atom {})
                  tg/answer-callback-query (fn [& args] (swap! answers conj args))
                  edit/edit-message! (fn [& args] (swap! edits conj args) :confirmed)]
      (let [owner "tg-42:-100:17"
            cursor (result-store/cache-result-pool! owner "q" [{:id 1} {:id 2}] 1)
            callback {:callback-id "stale" :chat-id -100 :user-id 42
                      :thread-id 17 :msg-id 2 :data (str "page:" cursor)}]
        (result-store/bind-result-message! owner cursor 2 :rich)
        (handle-callback (assoc callback :user-id 99))
        (handle-callback (assoc callback :msg-id 3))
        (handle-callback (assoc callback :thread-id 18))))
    (is (= 3 (count @answers)))
    (is (every? #(true? (:show-alert (apply hash-map (rest %)))) @answers))
    (is (empty? @edits))))

(deftest navigation-retries-failed-edits-and-rejects-old-buttons
  (let [handle @#'bot/handle-callback
        edits (atom [])
        views (atom [])
        fail? (atom true)
        cards (mapv (fn [n] {:id n :title (str "Item " n) :price n :currency "KGS"
                             :url (str "https://lalafo.kg/ad/" n)}) (range 1 12))]
    (with-redefs [result-store/result-pools (atom {})
                  result-store/ad-cache (atom {})
                  tg/answer-callback-query (fn [& _])
                  t/remember-view! (fn [_ page] (swap! views conj (mapv :id page)))
                  edit/edit-message! (fn [_ message-id _ html keyboard]
                                       (swap! edits conj [message-id html keyboard])
                                       (if @fail? :rejected :confirmed))]
      (let [owner "tg-42:-100:17"
            cursor (result-store/cache-result-pool! owner "q" cards 5 {:cards cards})
            base {:callback-id "page" :chat-id -100 :user-id 42 :thread-id 17 :msg-id 7}
            callback (assoc base :data (str "page:" cursor))]
        (result-store/bind-result-message! owner cursor 7 :rich)
        (handle callback)
        (is (empty? @views))
        (reset! fail? false)
        (handle callback)
        (handle callback)
        (is (= [[6 7 8 9 10]] @views))
        (is (= 2 (count @edits)))
        (let [buttons (mapcat identity (get-in (last @edits) [2 "inline_keyboard"]))
              back (some #(when (= "Назад" (get % "text")) (get % "callback_data")) buttons)
              next (some #(when (= "Дальше" (get % "text")) (get % "callback_data")) buttons)]
          (handle (assoc base :data back))
          (is (= [1 2 3 4 5] (last @views)))
          (handle (assoc base :data next))
          (is (= 3 (count @edits)))
          (is (every? #(= 7 (first %)) @edits)))))))

(deftest sorting-from-a-later-page-resets-the-displayed-range-and-closes-menu
  (let [handle @#'bot/handle-callback
        edits (atom [])
        views (atom [])
        cards (mapv (fn [n] {:id n :title (str "Item " n) :price n :currency "KGS"
                             :url (str "https://lalafo.kg/ad/" n)}) (range 1 9))
        callback-for (fn [keyboard prefix]
                       (some #(let [data (get % "callback_data" "")]
                                (when (str/starts-with? data prefix) data))
                             (mapcat identity (get keyboard "inline_keyboard"))))]
    (with-redefs [result-store/result-pools (atom {})
                  result-store/ad-cache (atom {})
                  tg/answer-callback-query (fn [& _])
                  t/remember-view! (fn [_ page] (swap! views conj (mapv :id page)))
                  edit/edit-message! (fn [_ message-id _ html keyboard]
                                       (swap! edits conj {:id message-id :html html :keyboard keyboard})
                                       :confirmed)]
      (let [owner "tg-42:-100:17"
            cursor (result-store/cache-result-pool! owner "q" cards 5
                                                     {:cards cards :sort-mode :price-asc})
            base {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17 :msg-id 7}]
        (result-store/bind-result-message! owner cursor 7 :rich)
        (handle (assoc base :data (str "page:" cursor)))
        (is (= [6 7 8] (last @views)))
        (let [page-html (:html (last @edits))
              open (callback-for (:keyboard (last @edits)) "order:")]
          (handle (assoc base :data open))
          (is (= page-html (:html (last @edits))))
          (is (= [[6 7 8]] @views))
          (let [sort-data (callback-for (:keyboard (last @edits)) "sort:price-desc:")]
            (handle (assoc base :data sort-data))
            (is (= [8 7 6 5 4] (last @views)))
            (is (= 8 (:id (result-store/get-ad owner 1))))
            (is (nil? (callback-for (:keyboard (last @edits)) "sort:")))
            (is (nil? (callback-for (:keyboard (last @edits)) "back:")))
            (handle (assoc base :data sort-data))
            (is (= 3 (count @edits)))
            (is (every? #(= 7 (:id %)) @edits))))))))

(deftest empty-success-offers-alert-setup-without-a-result-cursor
  (let [sent (atom [])]
    (with-redefs-fn
      {#'t/ask-stream (fn [& _]
                       {:text "" :cards [] :pool [] :query "планшет"
                        :search-status :ok :selection {:input-count 0}
                        :request {:task-id "empty-search" :user-want "планшет"
                                  :queries ["планшет"] :price-max 5000}})
       #'tg/send-message (fn [& _] {"message_id" 1})
       #'tg/send-md (fn [& _] {"ok" true})
       #'tg/call (fn [method body]
                   (when (= "sendRichMessage" method) (swap! sent conj body))
                   {"ok" true "result" {"message_id" 2}})
       #'tg/edit-message (fn [& _])
       #'tg/delete-message (fn [& _])
       #'conversation/rename-topic! (fn [& _])}
      #(conversation/handle-message!
        {:chat-id -100 :user-id 42 :thread-id 19 :text "планшет до 5000"}))
    (let [buttons (mapcat identity (get-in (last @sent) ["reply_markup" "inline_keyboard"]))]
      (is (= ["🔔"] (mapv #(get % "text") buttons)))
      (is (= 19 (get (last @sent) "message_thread_id"))))))
