(ns tapalakbot.result-delivery-test
  (:require [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [clojure.test :refer [deftest is]]
            [tapalakbot.result-delivery :as delivery]))

(defn- cards [n]
  (mapv (fn [i]
          {:id i :title (str "Товар " i) :price 10000 :currency "KGS"
           :platform :lalafo :url (str "https://lalafo.kg/bishkek/ads/item-id-" i)
           :image (str "https://img.example/" i ".jpg")})
        (range 1 (inc n))))

(deftest results-offer-only-view-controls-and-owned-alert-setup
  (let [alert {"text" "🔔" "callback_data" "alert:owned-token"}
        keyboard (delivery/results-keyboard
                  "cursor" true
                  {:cards (cards 1) :alert-keyboard {"inline_keyboard" [[alert]]}})
        buttons (mapcat identity (get keyboard "inline_keyboard"))]
    (is (= alert (get-in keyboard ["inline_keyboard" 0 1])))
    (is (= "page:cursor" (get-in keyboard ["inline_keyboard" 0 0 "callback_data"])))
    (is (= #{"page:cursor" "sort:price-asc:cursor" "sort:price-desc:cursor"
             "sort:relevance:cursor" "alert:owned-token"}
           (set (map #(get % "callback_data") buttons))))))


(deftest failed-rich-media-retries-with-all-links-and-without-media
  (let [sent (atom [])
        source (cards 20)]
    (with-redefs [tg/send-md (fn [& _] {"message_id" 1})
                  tg/send-rich-message
                  (fn [_ & options]
                    (let [opts (apply hash-map options)]
                      (swap! sent conj opts)
                      (when-not (str/includes? (:html opts) "<img")
                        {"message_id" 2})))]
      (delivery/send-reply! 42 {:intro "Подборка" :cards source}
                            {:thread-id 17 :keyboard {"inline_keyboard" []}}))
    (is (= 2 (count @sent)))
    (is (every? #(str/includes? (:html (second @sent)) (:url %)) source))
    (is (not (str/includes? (:html (second @sent)) "<img")))
    (is (= 17 (:thread-id (second @sent))))))

(deftest legacy-fallback-never-loses-overflow-cards-or-controls
  (let [sent (atom [])
        source (cards 20)
        keyboard {"inline_keyboard" [[{"text" "Ещё" "callback_data" "page:abc"}]]}]
    (with-redefs [tg/send-md (fn [& _] {"message_id" 1})
                  tg/send-rich-message (fn [& _] (throw (ex-info "Rich unavailable" {})))
                  tg/send-message
                  (fn [_ text & options]
                    (swap! sent conj {:text text :options (apply hash-map options)})
                    {"message_id" 2})]
      (delivery/send-reply! 42 {:intro "Подборка" :cards source}
                            {:keyboard keyboard :thread-id 17}))
    (let [text (str/join "\n" (map :text @sent))]
      (is (every? #(str/includes? text (:url %)) source)))
    (is (every? #(= keyboard (get-in % [:options :reply_markup])) @sent))
    (is (every? #(= 17 (get-in % [:options :thread-id])) @sent))))
