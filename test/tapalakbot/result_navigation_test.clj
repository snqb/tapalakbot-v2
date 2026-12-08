(ns tapalakbot.result-navigation-test
  (:require [clj-harness.telegram :as tg]
            [clojure.test :refer [deftest is]]
            [tapalakbot.core :as core]
            [tapalakbot.result-navigation :as navigation]
            [tapalakbot.result-edit :as edit]
            [tapalakbot.result-store :as store]))

(deftest uncertain-sort-invalidates-numbers-until-proposed-cursor-is-seen
  (let [edits (atom [])
        cards [{:id :a :price 1 :currency "KGS"} {:id :b :price 2 :currency "KGS"}]
        owner "tg-42:-100:17"]
    (with-redefs [store/result-pools (atom {}) store/ad-cache (atom {})
                  tg/answer-callback-query (fn [& _])
                  core/remember-view! (fn [& _])
                  edit/edit-message! (fn [_ _ _ _ keyboard]
                                       (swap! edits conj keyboard) :unknown)]
      (let [cursor (store/cache-result-pool! owner "q" cards {})
            message {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17 :msg-id 7}
            _ (store/bind-result-message! owner cursor 7 :rich cards)
            _ (store/complete-result-delivery! owner cursor)
            _ (store/cache-ads! owner cards)]
        (navigation/handle-callback! (assoc message :data (str "sort:price-desc:" cursor)))
        (is (nil? (store/get-ad owner 1)))
        (let [data (get-in (first @edits) ["inline_keyboard" 0 0 "callback_data"])]
          (navigation/handle-callback! (assoc message :msg-id 8 :data data))
          (is (nil? (store/get-ad owner 1)))
          (navigation/handle-callback! (assoc message :data data))
          (is (= :b (:id (store/get-ad owner 1)))))))))

(deftest stale-page-and-back-are-rejected-even-for-owner
  (let [answers (atom []) edits (atom [])]
    (with-redefs [store/result-pools (atom {})
                  tg/answer-callback-query (fn [& args] (swap! answers conj args))
                  edit/edit-message! (fn [& args] (swap! edits conj args))]
      (let [cursor (store/cache-result-pool! "tg-42:-100:17" "q" [{:id 1}] {})
            message {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17 :msg-id 7}]
        (store/bind-result-message! "tg-42:-100:17" cursor 7 :rich)
        (store/complete-result-delivery! "tg-42:-100:17" cursor)
        (doseq [kind ["page:" "back:"]]
          (navigation/handle-callback! (assoc message :data (str kind cursor)))))
      (is (= 2 (count @answers)))
      (is (empty? @edits)))))

