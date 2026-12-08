(ns tapalakbot.result-flow-test
  (:require [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [clojure.test :refer [deftest is use-fixtures]]
            [tapalakbot.bot :as bot]
            [tapalakbot.core :as t]
            [tapalakbot.telegram-conversation :as conversation]
            [tapalakbot.result-edit :as edit]
            [tapalakbot.result-delivery :as delivery]
            [tapalakbot.result-store :as result-store]))

(use-fixtures :each
  (fn [f]
    (with-redefs [tg/send-message (constantly {"message_id" 1})
                  tg/edit-message (fn [& _])
                  tg/delete-message (fn [& _])
                  tg/edit-forum-topic (fn [& _])
                  tg/answer-callback-query (fn [& _])]
      (f))))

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
       #'delivery/send-rich! (fn [_ html keyboard thread-id]
                               (swap! sent conj {"rich_message" {"html" html}
                                                 "reply_markup" keyboard
                                                 "message_thread_id" thread-id})
                               {"message_id" 2})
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
            cursor (result-store/cache-result-pool! owner "q" [{:id 1} {:id 2}] {})
            callback {:callback-id "stale" :chat-id -100 :user-id 42
                      :thread-id 17 :msg-id 2 :data (str "page:" cursor)}]
        (result-store/bind-result-message! owner cursor 2 :rich)
        (handle-callback (assoc callback :user-id 99))
        (handle-callback (assoc callback :msg-id 3))
        (handle-callback (assoc callback :thread-id 18))))
    (is (= 3 (count @answers)))
    (is (every? #(true? (:show-alert (apply hash-map (rest %)))) @answers))
    (is (empty? @edits))))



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
       #'delivery/send-rich! (fn [_ html keyboard thread-id]
                               (swap! sent conj {"rich_message" {"html" html}
                                                 "reply_markup" keyboard
                                                 "message_thread_id" thread-id})
                               {"message_id" 2})
       #'tg/edit-message (fn [& _])
       #'tg/delete-message (fn [& _])
       #'conversation/rename-topic! (fn [& _])}
      #(conversation/handle-message!
        {:chat-id -100 :user-id 42 :thread-id 19 :text "планшет до 5000"}))
    (let [buttons (mapcat identity (get-in (last @sent) ["reply_markup" "inline_keyboard"]))]
      (is (= ["🔔"] (mapv #(get % "text") buttons)))
      (is (= 19 (get (last @sent) "message_thread_id"))))))

(deftest overflow-sort-publishes-confirmed-prefix-without-replaying-unknown-send
  (let [sent (atom [])
        attempts (atom 0)
        sorting? (atom false)
        edits (atom [])
        cards (mapv (fn [n] {:id n :title (str "Item " n) :price n :currency "KGS"
                              :url (str "https://lalafo.kg/ad/" n "/"
                                        (apply str (repeat 1000 "x")))})
                    (range 1 81))
        owner "tg-42:-100:17"]
    (with-redefs [result-store/result-pools (atom {})
                  result-store/ad-cache (atom {})
                  t/ask-stream (fn [& _] {:cards cards :pool cards :query "q" :search-status :ok})
                  t/remember-view! (fn [& _])
                  tg/delete-message (fn [& _])
                  tg/answer-callback-query (fn [& _])
                  edit/edit-message! (fn [& args] (swap! edits conj args) :confirmed)
                  delivery/send-rich!
                  (fn [_ html keyboard thread-id]
                    (if (and @sorting? (= 2 (swap! attempts inc)))
                      nil
                      (let [id (+ 10 (count @sent))]
                        (swap! sent conj {:html html :keyboard keyboard
                                          :thread-id thread-id :id id})
                        {"message_id" id})))]
      (conversation/handle-message! {:chat-id -100 :user-id 42 :thread-id 17 :text "q"})
      (let [initial-count (count @sent)
            first-message (first @sent)
            order-data (get-in first-message [:keyboard "inline_keyboard" 0 0 "callback_data"])
            cursor (subs order-data (count "order:"))
            callback {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17
                      :msg-id (:id first-message)}]
        (is (< 1 initial-count))
        (is (= 80 (:id (result-store/get-ad owner 80))))
        (reset! sorting? true)
        (@#'bot/handle-callback (assoc callback :data (str "sort:price-desc:" cursor)))
        (is (= 2 @attempts))
        (is (= (inc initial-count) (count @sent)))
        (is (= 80 (:id (result-store/get-ad owner 1))))
        (is (nil? (result-store/get-ad owner 80)))
        (is (empty? @edits))
        (@#'bot/handle-callback (assoc callback :data order-data))
        (is (= 2 @attempts))))))

(deftest initial-unknown-overflow-keeps-only-confirmed-numbered-prefix
  (let [calls (atom 0)
        cards (mapv (fn [n] {:id n :title (str "Item " n) :price n :currency "KGS"
                              :url (str "https://lalafo.kg/ad/" n "/"
                                        (apply str (repeat 1000 "x")))})
                    (range 1 81))
        owner "tg-42:-100:17"]
    (with-redefs [result-store/result-pools (atom {})
                  result-store/ad-cache (atom {})
                  t/ask-stream (fn [& _] {:cards cards :pool cards :query "q" :search-status :ok})
                  t/remember-view! (fn [& _])
                  tg/delete-message (fn [& _])
                  delivery/send-rich! (fn [& _] (when (= 1 (swap! calls inc)) {"message_id" 7}))]
      (conversation/handle-message! {:chat-id -100 :user-id 42 :thread-id 17 :text "q"})
      (is (= 2 @calls))
      (is (= 1 (:id (result-store/get-ad owner 1))))
      (is (nil? (result-store/get-ad owner 80))))))
