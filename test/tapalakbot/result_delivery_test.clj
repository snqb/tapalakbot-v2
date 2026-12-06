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

(deftest browsing-shows-one-row-not-all-sort-modes
  (let [alert {"text" "🔔" "callback_data" "alert:owned"}
        context {:cards (cards 1) :alert-keyboard {"inline_keyboard" [[alert]]}}
        rows #(get (delivery/results-keyboard %1 %2 %3) "inline_keyboard")]
    (is (= [[{"text" "Дальше" "callback_data" "page:cursor"}
             {"text" "Порядок" "callback_data" "order:cursor"} alert]]
           (rows "cursor" true context)))
    (is (= [[{"text" "Назад" "callback_data" "back:last"}
             {"text" "Порядок" "callback_data" "order:last"} alert]]
           (rows "last" false (assoc context :has-back true))))
    (is (= [[alert]] (rows nil false (assoc context :sort-menu? true))))))

(deftest menu-keeps-navigation-and-exposes-only-available-sort-modes
  (let [context {:sort-menu? true :has-back true :cards (cards 3)}
        rows #(get (delivery/results-keyboard "view" true %) "inline_keyboard")
        labels #(mapv (fn [row] (mapv (fn [btn] (get btn "text")) row)) (rows %))]
    (is (= [["Назад" "Дальше" "Свернуть"] ["✓ Цена ↑" "Цена ↓"] ["По соответствию"]]
           (labels context)))
    (let [with-rec (-> context (assoc-in [:cards 2 :recommendation] {:position 1})
                       (assoc :sort-mode :recommended))]
      (is (= [["Назад" "Дальше" "Свернуть"] ["Цена ↑" "Цена ↓"]
              ["По соответствию" "✓ По рекомендации"]]
             (labels with-rec)))
      (is (= ["back:view" "page:view" "order-close:view" "sort:price-asc:view"
              "sort:price-desc:view" "sort:relevance:view" "sort:recommended:view"]
             (mapv #(get % "callback_data") (mapcat identity (rows with-rec))))))))

(deftest legacy-send-returns-confirmed-message-identity
  (with-redefs [tg/send-rich-message (fn [& _] nil)
                tg/send-message (fn [& _] {"ok" true "result" {"message_id" 37}})]
    (is (= {:message {"message_id" 37} :representation :legacy}
           (delivery/send-reply! 42 {:cards (cards 1)} {})))))

(deftest failed-rich-and-legacy-sends-are-not-reported-as-success
  (with-redefs [tg/send-rich-message (fn [& _] {"ok" false})
                tg/send-message (fn [& _] nil)]
    (is (thrown? Exception (delivery/send-reply! 42 {:cards (cards 1)} {})))))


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
        keyboard {"inline_keyboard" [[{"text" "Дальше" "callback_data" "page:abc"}]]}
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
  (let [sent (atom [])
        keyboard {"inline_keyboard" [[{"text" "🔔" "callback_data" "alert:token"}]]}]
    (with-redefs-fn
      {#'tg/call (fn [method body & _]
                   (swap! sent conj {:method method :body body})
                   {"ok" true "result" {"message_id" (count @sent)}})}
      #(delivery/send-reply! 42 {:intro "Уточните запрос" :cards []}
                             {:keyboard keyboard :thread-id 17}))
    (is (= ["sendRichMessage" "sendRichMessage"] (mapv :method @sent)))
    (is (= "Уточните запрос" (get-in @sent [0 :body "rich_message" "markdown"])))
    (is (= keyboard (get-in @sent [1 :body "reply_markup"])))
    (is (every? #(= 17 (get-in % [:body "message_thread_id"])) @sent))))
