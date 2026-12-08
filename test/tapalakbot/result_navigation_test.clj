(ns tapalakbot.result-navigation-test
  (:require [clj-harness.telegram :as tg]
            [clojure.test :refer [deftest is]]
            [tapalakbot.core :as core]
            [tapalakbot.result-navigation :as navigation]
            [tapalakbot.result-edit :as edit]
            [tapalakbot.result-store :as store]))

(deftest uncertain-sort-invalidates-only-its-group-until-proposed-cursor-is-seen
  (let [edits (atom [])
        owner "tg-42:-100:17"
        cards [{:id :a :price 1 :currency "KGS"} {:id :b :price 2 :currency "KGS"}]]
    (with-redefs [store/result-pools (atom {}) store/ad-cache (atom {})
                  tg/answer-callback-query (fn [& _])
                  core/remember-view! (fn [& _])
                  edit/edit-message! (fn [_ _ _ _ keyboard]
                                       (swap! edits conj keyboard) :unknown)]
      (let [[direct possible] (store/cache-result-groups!
                               owner "q" [{:result-group :direct :cards cards}
                                          {:result-group :possible :cards [{:id :c}]}] {})
            cursor (:cursor-id direct)
            message {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17 :msg-id 7}]
        (doseq [[group id] [[direct 7] [possible 8]]]
          (store/bind-result-message! owner (:cursor-id group) id :rich (:cards group) "html")
          (store/complete-result-delivery! owner (:cursor-id group)))
        (store/cache-ads! owner (store/confirmed-result-cards owner))
        (navigation/handle-callback! (assoc message :data (str "sort:price-desc:" cursor)))
        (is (nil? (store/get-ad owner 1)))
        (is (= :c (:id (store/get-ad owner 3))))
        (let [data (some #(let [v (get % "callback_data")]
                            (when (and v (re-find #"^(order|page):" v)) v))
                         (mapcat identity (get (first @edits) "inline_keyboard")))]
          (is (some? data))
          (navigation/handle-callback! (assoc message :msg-id 8 :data data))
          (is (nil? (store/get-ad owner 1)))
          (navigation/handle-callback! (assoc message :data data))
          (is (= :b (:id (store/get-ad owner 1))))
          (is (= :c (:id (store/get-ad owner 3)))))))))

(deftest stale-page-and-back-are-rejected-even-for-owner
  (let [answers (atom []) edits (atom []) owner "tg-42:-100:17"]
    (with-redefs [store/result-pools (atom {})
                  tg/answer-callback-query (fn [& args] (swap! answers conj args))
                  edit/edit-message! (fn [& args] (swap! edits conj args))]
      (let [group (first (store/cache-result-groups! owner "q"
                                                     [{:result-group :direct :cards [{:id 1}]}] {}))
            cursor (:cursor-id group)
            message {:callback-id "cb" :chat-id -100 :user-id 42 :thread-id 17 :msg-id 7}]
        (store/bind-result-message! owner cursor 7 :rich (:cards group) "html")
        (store/complete-result-delivery! owner cursor)
        (doseq [kind ["page:" "back:"]]
          (navigation/handle-callback! (assoc message :data (str kind cursor)))))
      (is (= 2 (count @answers)))
      (is (empty? @edits)))))

