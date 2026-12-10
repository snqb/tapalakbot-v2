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

(deftest initial-groups-sort-independently-in-their-original-messages
  (let [sent (atom []) edited (atom []) calls (atom 0)
        pool [{:id :expensive :title "High" :price 300 :currency "KGS"
               :params {"Цвет" "синий" "Процессор" "Core i7"}
               :url "https://lalafo.kg/ad/high" :decision {:fit :direct}}
              {:id :cheap :title "Low" :price 100 :currency "KGS"
               :params {"Цвет" "красный" "Процессор" "Ryzen 5"}
               :url "https://lalafo.kg/ad/low" :decision {:fit "direct"}}
              {:id :review :title "Review" :price 50 :currency "KGS"
               :params {"Цвет" "серый" "Процессор" "Core i3"}
               :url "https://lalafo.kg/ad/review" :decision {:fit :possible}}]
        owner "tg-42:-100:17"]
    (with-redefs [result-store/result-pools (atom {}) result-store/ad-cache (atom {})
                  t/ask-stream (fn [& _] (swap! calls inc)
                                 {:cards pool :pool pool :query "q" :compare-by ["Процессор"]
                                  :search-status :ok})
                  t/remember-view! (fn [& _])
                  conversation/rename-topic! (fn [& _])
                  delivery/send-rich! (fn [_ html keyboard thread-id]
                                        (let [id (+ 2 (count @sent))]
                                          (swap! sent conj {:id id :html html :keyboard keyboard
                                                            :thread-id thread-id})
                                          {"message_id" id}))
                  edit/edit-message! (fn [_ id representation html keyboard]
                                       (swap! edited conj {:id id :representation representation
                                                           :html html :keyboard keyboard})
                                       :confirmed)]
      (conversation/handle-message! {:chat-id -100 :user-id 42 :thread-id 17 :text "q"})
      (is (= 2 (count @sent)))
      (let [[direct possible] @sent
            callback {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17 :msg-id (:id direct)}
            order-data (some #(let [v (get % "callback_data")]
                                (when (and v (str/starts-with? v "order:")) v))
                             (mapcat identity (get-in direct [:keyboard "inline_keyboard"])))]
        (is (str/includes? (:html direct) "https://lalafo.kg/ad/low"))
        (is (not (str/includes? (:html direct) "https://lalafo.kg/ad/review")))
        (is (str/includes? (:html possible) "https://lalafo.kg/ad/review"))
        (is (every? #(str/includes? (:html direct) %) ["Core i7" "Ryzen 5"]))
        (is (str/includes? (:html possible) "Core i3"))
        (@#'bot/handle-callback (assoc callback :data order-data))
        (is (= (:html direct) (:html (first @edited))))
        (let [sort-data (some #(let [v (get % "callback_data")]
                                 (when (and v (str/starts-with? v "sort:price-desc:")) v))
                              (mapcat identity (get-in (first @edited) [:keyboard "inline_keyboard"])))]
          (@#'bot/handle-callback (assoc callback :data sort-data))
          (is (= (:id direct) (:id (second @edited))))
          (is (str/includes? (:html (second @edited)) "Core i7"))
          (is (= :expensive (:id (result-store/get-ad owner 1))))
          (is (= :review (:id (result-store/get-ad owner 3))))
          (is (= 2 (count @sent)))
          (is (= 1 @calls)))))))

(deftest stale-pages-alert-without-disclosing-cards
  (let [handle-callback @#'bot/handle-callback
        answers (atom [])
        edits (atom [])]
    (with-redefs [result-store/result-pools (atom {})
                  tg/answer-callback-query (fn [& args] (swap! answers conj args))
                  edit/edit-message! (fn [& args] (swap! edits conj args) :confirmed)]
      (let [owner "tg-42:-100:17"
            cursor (:cursor-id (first (result-store/cache-result-groups!
                                       owner "q" [{:result-group :direct :cards [{:id 1} {:id 2}]}] {})))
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

(deftest overflow-pages-edit-one-message-and-back-restores-exact-content
  (let [sent (atom []) edits (atom []) outcome (atom :confirmed)
        cards (mapv (fn [n] {:id n :title (str "Item " n) :price n :currency "KGS"
                              :decision {:fit :direct}
                              :params {"Цвет" "белый" "Процессор" (str "CPU-" n)}
                              :url (str "https://lalafo.kg/ad/" n "/" (apply str (repeat 1000 "x")))})
                    (range 1 81))
        owner "tg-42:-100:17"
        callback {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17 :msg-id 7}
        button (fn [keyboard prefix]
                 (some #(let [v (get % "callback_data")]
                          (when (and v (str/starts-with? v prefix)) v))
                       (mapcat identity (get keyboard "inline_keyboard"))))]
    (with-redefs [result-store/result-pools (atom {}) result-store/ad-cache (atom {})
                  t/ask-stream (fn [& _] {:cards cards :pool cards :query "q" :search-status :ok
                                          :compare-by ["Процессор"]})
                  t/remember-view! (fn [& _])
                  conversation/rename-topic! (fn [& _])
                  edit/edit-message! (fn [_ id _ html keyboard]
                                       (swap! edits conj {:id id :html html :keyboard keyboard})
                                       @outcome)
                  delivery/send-rich! (fn [_ html keyboard _]
                                        (swap! sent conj {:html html :keyboard keyboard})
                                        {"message_id" 7})]
      (conversation/handle-message! {:chat-id -100 :user-id 42 :thread-id 17 :text "q"})
      (is (= 1 (count @sent)))
      (let [first-page (first @sent)
            next-data (button (:keyboard first-page) "page:")]
        (is (some? next-data))
        (reset! outcome :rejected)
        (@#'bot/handle-callback (assoc callback :data next-data))
        (is (= 1 (:id (result-store/get-ad owner 1))))
        (reset! outcome :confirmed)
        (@#'bot/handle-callback (assoc callback :data next-data))
        (let [next-page (last @edits)
              back-data (button (:keyboard next-page) "back:")]
          (is (= 7 (:id next-page)))
          (let [next-id (:id (first (result-store/confirmed-result-cards owner)))]
            (is (> next-id 1))
            (is (str/includes? (:html next-page) (str "CPU-" next-id "<"))))
          (is (some? back-data))
          (@#'bot/handle-callback (assoc callback :data back-data))
          (is (= (:html first-page) (:html (last @edits))))
          (is (= 1 (:id (result-store/get-ad owner 1))))
          (loop [keyboard (:keyboard (last @edits))
                 seen (set (map :id (result-store/confirmed-result-cards owner)))]
            (if-let [data (button keyboard "page:")]
              (do (@#'bot/handle-callback (assoc callback :data data))
                  (let [visible (result-store/confirmed-result-cards owner)]
                    (recur (:keyboard (last @edits)) (into seen (map :id visible)))))
              (is (= (set (range 1 81)) seen))))
          (let [order-data (button (:keyboard (last @edits)) "order:")]
            (@#'bot/handle-callback (assoc callback :data order-data))
            (let [sort-data (button (:keyboard (last @edits)) "sort:price-desc:")]
              (@#'bot/handle-callback (assoc callback :data sort-data))
              (is (= 80 (:id (result-store/get-ad owner 1))))
              (is (nil? (button (:keyboard (last @edits)) "back:")))
              (is (= 1 (count @sent))))))))))

(deftest unknown-second-group-does-not-invalidate-first-group
  (let [calls (atom 0)
        cards [{:id :direct :title "Direct" :price 1 :currency "KGS"
                :url "https://lalafo.kg/ad/direct" :decision {:fit :direct}}
               {:id :possible :title "Possible" :price 2 :currency "KGS"
                :url "https://lalafo.kg/ad/possible" :decision {:fit "possible"}}]
        owner "tg-42:-100:17"]
    (with-redefs [result-store/result-pools (atom {}) result-store/ad-cache (atom {})
                  t/ask-stream (fn [& _] {:cards cards :pool cards :query "q" :search-status :ok})
                  t/remember-view! (fn [& _])
                  conversation/rename-topic! (fn [& _])
                  delivery/send-rich! (fn [& _] (when (= 1 (swap! calls inc)) {"message_id" 7}))]
      (conversation/handle-message! {:chat-id -100 :user-id 42 :thread-id 17 :text "q"})
      (is (= 2 @calls))
      (is (= :direct (:id (result-store/get-ad owner 1))))
      (is (nil? (result-store/get-ad owner 2))))))
