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
    (is (= "Ещё 5" (get-in keyboard ["inline_keyboard" 0 0 "text"])))
    (is (= "page:cursor" (get-in keyboard ["inline_keyboard" 0 0 "callback_data"])))
    (is (= #{"page:cursor" "sort:price-asc:cursor" "sort:price-desc:cursor"
             "sort:relevance:cursor" "alert:owned-token"}
           (set (map #(get % "callback_data") buttons))))))


(deftest cards-send-one-text-only-rich-message-without-intro
  (let [sent (atom [])
        intros (atom [])
        source (cards 5)]
    (with-redefs [tg/send-md (fn [& args] (swap! intros conj args))
                  tg/send-rich-message
                  (fn [_ & options]
                    (swap! sent conj (apply hash-map options))
                    {"message_id" 2})]
      (delivery/send-reply! 42 {:intro "Подборка" :cards source}
                            {:thread-id 17 :keyboard {"inline_keyboard" []}}))
    (is (empty? @intros))
    (is (= 1 (count @sent)))
    (is (every? #(str/includes? (:html (first @sent)) (:url %)) source))
    (is (not (str/includes? (:html (first @sent)) "<img")))
    (is (= 17 (:thread-id (first @sent))))))

(deftest legacy-fallback-never-loses-overflow-cards-or-controls
  (let [sent (atom [])
        source (cards 5)
        keyboard {"inline_keyboard" [[{"text" "Ещё 5" "callback_data" "page:abc"}]]}
        rich-attempts (atom 0)]
    (with-redefs [tg/send-md (fn [& _] {"message_id" 1})
                  tg/send-rich-message (fn [& _]
                                         (swap! rich-attempts inc)
                                         (throw (ex-info "Rich unavailable" {})))
                  tg/send-message
                  (fn [_ text & options]
                    (swap! sent conj {:text text :options (apply hash-map options)})
                    {"message_id" 2})]
      (delivery/send-reply! 42 {:intro "Подборка" :cards source}
                            {:keyboard keyboard :thread-id 17}))
    (is (= 1 @rich-attempts))
    (let [text (str/join "\n" (map :text @sent))]
      (is (every? #(str/includes? text (:url %)) source)))
    (is (every? #(= keyboard (get-in % [:options :reply_markup])) @sent))
    (is (every? #(= 17 (get-in % [:options :thread-id])) @sent))))

(deftest empty-results-keep-intro-and-controls
  (let [intros (atom [])
        sent (atom [])
        keyboard {"inline_keyboard" [[{"text" "🔔" "callback_data" "alert:token"}]]}]
    (with-redefs [tg/send-md (fn [_ text & _] (swap! intros conj text) {"message_id" 1})
                  tg/send-rich-message (fn [_ & options]
                                         (swap! sent conj (apply hash-map options))
                                         {"message_id" 2})]
      (delivery/send-reply! 42 {:intro "Уточните запрос" :cards []}
                            {:keyboard keyboard :thread-id 17}))
    (is (= ["Уточните запрос"] @intros))
    (is (= keyboard (:reply-markup (first @sent))))))
