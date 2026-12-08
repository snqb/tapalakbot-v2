(ns tapalakbot.dynamic-pages-test
  (:require [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [clojure.test :refer [deftest is]]
            [tapalakbot.result-delivery :as delivery]
            [tapalakbot.result-order :as order]))

(defn- dense-card [id]
  {:id id :result-index id :title (str "Планшет " id)
   :price (+ 1000 id) :currency "KGS"
   :url (str "https://lalafo.kg/ad/" id "/" (apply str (repeat 1000 "a")))})

(deftest overflow-stays-cached-behind-one-page-control
  (let [cards (mapv dense-card (range 1 81))
        sent (atom [])
        delivered (atom [])]
    (with-redefs [delivery/send-rich!
                  (fn [_ html keyboard thread-id]
                    (swap! sent conj {:html html :keyboard keyboard :thread-id thread-id})
                    {"message_id" (count @sent)})]
      (let [result (delivery/send-reply! 42 {:cards cards :pool-count 80}
                                         {:thread-id 17 :cursor-id "owned"
                                          :on-delivered #(swap! delivered into (:cards %))})]
        (is (:complete? result))))
    (is (= 1 (count @sent)))
    (is (< 5 (count @delivered) (count cards)))
    (is (= @delivered (subvec cards 0 (count @delivered))))
    (is (every? #(str/includes? (:html (first @sent)) (:url %)) @delivered))
    (is (= "page:owned"
           (get-in (first @sent) [:keyboard "inline_keyboard" 0 0 "callback_data"])))
    (is (= 17 (:thread-id (first @sent))))))

(deftest unknown-send-never-replays-or-caches-unconfirmed-cards
  (let [cards (mapv dense-card (range 1 81))
        calls (atom 0)
        delivered (atom [])]
    (with-redefs [delivery/send-rich!
                  (fn [& _]
                    (swap! calls inc)
                    (throw (ex-info "response lost" {})))
                  tg/send-message (fn [& _] (throw (ex-info "must not fallback" {})))]
      (let [result (delivery/send-reply! 42 {:cards cards :pool-count 80}
                                         {:on-delivered #(swap! delivered into (:cards %))})]
        (is (false? (:complete? result)))
        (is (= :unknown (:status result)))))
    (is (= 1 @calls))
    (is (empty? @delivered))))

(deftest grouping-retains-every-accepted-card-and-its-selector-decision
  (let [source [{:id :possible :decision {:fit :possible}}
                {:id :direct :decision {:fit :direct}}
                {:id :string-direct :decision {:fit "direct"}}
                {:id :string-possible :decision {:fit "possible"}}
                {:id :unclassified}]
        groups (order/group-cards source)]
    (is (= [:direct :possible] (mapv :result-group groups)))
    (is (= [[:direct :string-direct] [:possible :string-possible :unclassified]]
           (mapv #(mapv :id (:cards %)) groups)))
    (is (= (set source) (set (mapcat :cards groups))))
    (doseq [group groups]
      (is (= [group] (order/group-cards (:cards group)))))
    (is (empty? (order/group-cards [])))))
