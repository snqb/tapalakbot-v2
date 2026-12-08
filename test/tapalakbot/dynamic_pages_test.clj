(ns tapalakbot.dynamic-pages-test
  (:require [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [clojure.test :refer [deftest is]]
            [tapalakbot.result-delivery :as delivery]))

(defn- dense-card [id]
  {:id id :result-index id :title (str "Планшет " id)
   :price (+ 1000 id) :currency "KGS"
   :url (str "https://lalafo.kg/ad/" id "/" (apply str (repeat 1000 "a")))})


(deftest overflow-is-sent-automatically-without-losing-source-cards
  (let [cards (mapv dense-card (range 1 81))
        sent (atom [])
        delivered (atom [])]
    (with-redefs [delivery/send-rich!
                  (fn [_ html keyboard thread-id]
                    (swap! sent conj {:html html :keyboard keyboard :thread-id thread-id})
                    {"message_id" (count @sent)})]
      (let [result (delivery/send-reply! 42 {:cards cards :pool-count 80}
                                         {:thread-id 17
                                          :on-delivered #(swap! delivered into (:cards %))})]
        (is (:complete? result))))
    (is (< 1 (count @sent)))
    (is (= cards @delivered))
    (is (every? #(str/includes? (str/join "\n" (map :html @sent)) (:url %)) cards))
    (is (every? #(= 17 (:thread-id %)) @sent))))

(deftest unknown-second-send-never-replays-or-caches-unsent-cards
  (let [cards (mapv dense-card (range 1 81))
        calls (atom 0)
        delivered (atom [])]
    (with-redefs [delivery/send-rich!
                  (fn [& _]
                    (if (= 1 (swap! calls inc))
                      {"message_id" 123}
                      (throw (ex-info "response lost" {}))))
                  tg/send-message (fn [& _] (throw (ex-info "must not fallback" {})))]
      (let [result (delivery/send-reply! 42 {:cards cards :pool-count 80}
                                         {:on-delivered #(swap! delivered into (:cards %))})]
        (is (false? (:complete? result)))
        (is (= :unknown (:status result)))))
    (is (= 2 @calls))
    (is (< 0 (count @delivered) (count cards)))
    (is (= @delivered (subvec cards 0 (count @delivered))))))
