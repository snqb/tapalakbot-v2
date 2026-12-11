(ns tapalakbot.search-test
  (:require [clojure.test :refer [deftest is]]
            [tapalakbot.budget-fx :as fx]
            [tapalakbot.lalafo :as lalafo]
            [tapalakbot.jev :as jev]
            [tapalakbot.search :as search]))

(defn- feed [rows]
  (constantly {"items" (mapv #(merge {"url" (str "/item/" (get % "id"))} %) rows)}))

(deftest card-retains-source-characteristics-without-changing-authoritative-fields
  (let [params [{"name" "Объём" "value" {"value" "2.0" "unit" "л"}}]
        source {"id" 42 "title" "Автомобиль" "desc" "Пробег: 100 км"
                "params" params "year" 2020 "mileage" "100 км"
                "engine" "2.0 л" "gearbox" "автомат"
                "price" 450000 "currency" "KGS" "price_kgs" 450000
                "url" "https://lalafo.kg/item/42"}
        card (search/lalafo-item->card source)]
    (is (= [2020 "100 км" "2.0 л" "автомат"]
           ((juxt :year :mileage :engine :gearbox) card)))
    (is (= ["Пробег: 100 км" params 450000 "KGS" 450000
            "https://lalafo.kg/item/42"]
           ((juxt :desc :params :price :currency :price-kgs :url) card)))))

(deftest selection-sees-full-description-without-title-token-loss
  (let [description (str (apply str (repeat 120 "Описание. "))
                         "Компактная дорожка для ходьбы под столом.")]
    (with-redefs [lalafo/get-json
                  (feed [{"id" "a" "title" "Bodyline" "price" 10000 "currency" "KGS"
                          "desc" description "url" "https://lalafo.kg/bishkek/ads/id-a"}])
                  jev/select-cards
                  (fn [query cards _]
                    (is (= "дорожка для ходьбы до 15000" query))
                    (is (= description (:desc (first cards))))
                    {:cards cards :selection {:input-count 1 :accepted-count 1}})]
      (let [result (search/search "дорожка для ходьбы до 15000"
                                  {:queries ["беговая дорожка"]})]
        (is (= ["a"] (mapv :id (:cards result))))
        (is (= 10000 (get-in result [:stats :avg])))))))

(deftest budget-checks-source-currency-before-semantic-selection
  (with-redefs [lalafo/get-json
                (feed [{"id" "kgs" "title" "Телефон" "price" 15000 "currency" "KGS"}
                       {"id" "usd" "title" "Телефон" "price" 200 "currency" "USD"}
                       {"id" "high" "title" "Телефон" "price" 25000 "currency" "KGS"}
                       {"id" "unknown" "title" "Телефон" "price" nil "currency" "KGS"}
                       {"id" "unknown-currency" "title" "Телефон" "price" 15000 "currency" nil}
                       {"id" "missing-currency" "title" "Телефон" "price" 15000}])
                jev/select-cards
                (fn [_ cards _]
                  (is (= ["kgs"] (mapv :id cards)))
                  {:cards cards :selection {:input-count 1 :accepted-count 1}})]
    (is (= ["kgs"] (mapv :id (:cards (search/search "телефон до 20000")))))))

(deftest missing-price-and-image-are-not-semantic-exclusions
  (with-redefs [lalafo/get-json
                (feed [{"id" "a" "title" "Пианино" "price" nil
                        "currency" "KGS" "desc" "Отдам пианино"}])
                jev/select-cards
                (fn [_ cards _] {:cards cards :selection {:accepted-count 1}})]
    (let [card (first (:cards (search/search "пианино")))]
      (is (= "a" (:id card)))
      (is (nil? (:price card)))
      (is (nil? (:image card))))))

(deftest unavailable-selector-is-not-an-empty-market
  (with-redefs [lalafo/get-json (feed [{"id" "a" "title" "Товар"}])
                jev/select-cards
                (fn [& _] (throw (ex-info "Unavailable" {:type :selection-unavailable})))]
    (let [result (search/search "товар")]
      (is (= :unavailable (:search-status result)))
      (is (empty? (:cards result))))))

(deftest empty-valid-selection-stays-empty
  (with-redefs [lalafo/get-json (feed [{"id" "a" "title" "Чехол" "price" 500}])
                jev/select-cards
                (fn [& _] {:cards [] :selection {:input-count 1 :accepted-count 0
                                                 :rejected-count 1}})]
    (let [result (search/search "телефон")]
      (is (= :ok (:search-status result)))
      (is (empty? (:cards result)))
      (is (= 1 (get-in result [:selection :rejected-count]))))))

(deftest marketplace-stats-never-mix-usd-and-kgs
  (let [stats @#'search/compute-stats]
    (is (= {:avg 1500000 :min 1000000 :max 2000000 :count 2}
           (stats [{:price 1000000 :currency "KGS"}
                   {:price 2000000 :currency "сом"}
                   {:price 22000 :currency "USD"}])))))

(deftest explicit-replacement-budget-removes-old-minimum-and-maximum
  (let [seen-query (atom nil)]
    (with-redefs [lalafo/get-json
                  (feed [{"id" "low" "title" "Телефон" "price" 5000 "currency" "KGS"}
                         {"id" "high" "title" "Телефон" "price" 40000 "currency" "KGS"}])
                  jev/select-cards
                  (fn [query cards _]
                    (reset! seen-query query)
                    {:cards cards :selection {}})]
      (let [result (search/search "телефон от 10000 до 20000"
                                  {:budget-override? true :price-min nil :price-max 50000})]
        (is (= ["low" "high"] (mapv :id (:cards result))))
        (is (nil? (get-in result [:qb-result :price-min])))
        (is (= 50000 (get-in result [:qb-result :price-max])))
        (is (not (re-find #"10000|20000" @seen-query)))))))

(deftest scaled-range-and-technical-constraint-survive-search-and-refinement
  (let [intent "телефон от 128 ГБ от 25 до 60 тыс. сом"
        rows (mapv (fn [price] {"id" (str price) "title" "Телефон" "price" price "currency" "KGS"})
                   [24999 25000 60000 60001])]
    (with-redefs [lalafo/get-json (feed rows)
                  jev/select-cards (fn [_ cards _] {:cards cards})]
      (let [initial (search/search intent)
            refined (search/search intent {:budget-override? true :price-max 25000})]
        (is (= ["25000" "60000"] (mapv :id (:cards initial))))
        (is (= ["24999" "25000"] (mapv :id (:cards refined))))
        (is (= "телефон от 128 ГБ\nДействующий бюджет в KGS: до 25000" (:query refined)))))))

(deftest explicit-rejected-ids-never-reenter-semantic-selection
  (let [seen (atom nil)]
    (with-redefs [lalafo/get-json
                  (feed [{"id" 101 "title" "Отвергнутый" "price" 1000 "currency" "KGS"}
                         {"id" 102 "title" "Другой" "price" 2000 "currency" "KGS"}])
                  jev/select-cards
                  (fn [_ cards _]
                    (reset! seen cards)
                    {:cards cards :selection {}})]
      (let [result (search/search "товар" {:excluded-ids ["101"]})]
        (is (= [102] (mapv :id @seen)))
        (is (= [102] (mapv :id (:cards result))))
        (is (= 2000 (:price (first (:cards result)))))))))

(deftest seen-front-page-does-not-conceal-an-affordable-new-listing
  (let [old (mapv #(hash-map "id" % "url" (str "/item/" %)) (range 200))
        later {"id" 300 "title" "Ноутбук" "url" "/item/300" "price" 100 "currency" "USD"
               "price_kgs" 9000 "description" "Цена в долларах, эквивалент указан площадкой."}
        calls (atom [])]
    (with-redefs [lalafo/get-json
                  (fn [_ _ params]
                    (swap! calls conj params)
                    (case (:page params)
                      1 {"items" old "_meta" {"hasMore" true}}
                      2 {"items" [(dissoc (assoc later "id" 299) "price_kgs") later]}))
                  jev/select-cards (fn [_ cards _] {:cards cards})]
      (let [r (search/search "ноутбук до 10000" {:excluded-ids (map str (range 200))})]
        (is (= [1 2] (mapv :page @calls)))
        (is (not-any? #(some % [:price_min :price_max]) @calls))
        (is (= :ok (:search-status r)))
        (is (= [300] (:evaluated-ids r)))
        (is (= [100 "USD" 9000 (get later "description") "https://lalafo.kg/item/300"]
               ((juxt :price :currency :price-kgs :desc :url) (first (:cards r)))))
        (is (= 202 (get-in r [:collection :raw])))))))

(deftest missing-second-page-is-not-a-successful-empty-market
  (with-redefs [lalafo/get-json (fn [_ _ {:keys [page]}]
                                 (when (= 1 page)
                                   {"items" [{"id" 1 "url" "/item/1"}] "_meta" {"hasMore" true}}))
                jev/select-cards (fn [_ cards _] {:cards cards})]
    (is (= :unavailable (:search-status (search/search "ноутбук" {:excluded-ids ["1"]}))))
    (let [partial (search/search "ноутбук")]
      (is (= :ok (:search-status partial)))
      (is (= [1] (:evaluated-ids partial)))
      (is (= 1 (get-in partial [:collection :failed-queries]))))))

(deftest office-dollar-bounds-use-source-currency-and-follow-pages
  (let [calls (atom [])
        seen (atom [])
        rows [{"id" "rate-10" "title" "Офис" "price" 10 "currency" "USD" "description" "10 долларов за м²"}
              {"id" "rate-15" "title" "Офис" "price" 15 "currency" "USD" "description" "15 долларов за м²"}
              {"id" "rate-20" "title" "Офис" "price" 20 "currency" "USD" "description" "20 долларов за м²"}
              {"id" "kgs" "title" "Офис" "price" 50000 "currency" "KGS"}
              {"id" "unknown" "title" "Офис" "price" 10}
              {"id" "high" "title" "Офис" "price" 451 "currency" "USD"}]
        later (mapv (fn [n] {"id" (str n) "title" "Офис" "price" n "currency" "USD"
                             "description" (str n " долларов в месяц за весь офис в центре")})
                    [350 400 450])]
    (with-redefs [fx/kgs-bounds (fn [_ _ max-price]
                                  {:price-max (* max-price 87M) :as-of "2026-12-11" :currency "USD"})
                  lalafo/get-json
                  (fn [_ _ {:keys [page]}]
                    (swap! calls conj page)
                    (case page
                      1 {"items" (mapv #(assoc % "url" (str "/item/" (get % "id"))) rows)
                         "_meta" {"hasMore" true}}
                      2 {"items" (mapv #(assoc % "url" (str "/item/" (get % "id"))) later)}))
                  jev/select-cards
                  (fn [_ cards opts]
                    (swap! seen conj opts)
                    {:cards (vec (remove #(re-find #"^rate-" (:id %)) cards))})]
      (doseq [[max-price expected] [[350 ["350"]] [400 ["350" "400"]] [450 ["350" "400" "450"]]]]
        (let [result (search/search (str "офисное помещение до " max-price "$ Бишкек центр"))]
          (is (= expected (mapv :id (:cards result))))
          (is (= "USD" (get-in result [:qb-result :budget-currency])))
          (is (= 9 (get-in result [:collection :raw])))
          (is (= 2 (get-in result [:collection :pages])))))
      (is (= [1 2 1 2 1 2] @calls))
      (is (= ["USD" "USD" "USD"] (mapv :budget-currency @seen))))))

(deftest persisted-unknown-currency-fails-closed
  (with-redefs [lalafo/get-json (fn [& _] (throw (AssertionError. "unexpected fetch")))]
    (doseq [currency [nil "unknown"]]
      (is (= :unavailable (:search-status
                           (search/search "офис" {:price-max 400 :budget-override? true
                                                   :budget-currency currency})))))))

(deftest source-national-price-is-only-a-labelled-kgs-equivalent
  (let [normalise (requiring-resolve 'tapalakbot.lalafo-collection/normalize-item)
        comparable (requiring-resolve 'tapalakbot.lalafo-collection/comparable-price)
        row (normalise {"id" 1 "url" "/item/1" "price" 400 "currency" "USD"
                        "national_price" {"price" 35000 "currency" {"code" "KGS"}}})]
    (is (= 400 (comparable row "USD")))
    (is (= 35000 (comparable row "KGS")))
    (is (nil? (comparable (normalise {"id" 2 "url" "/item/2" "price" 400 "currency" "USD"
                                      "national_price" {"price" 35000 "currency" {"code" "EUR"}}})
                          "KGS")))))

(deftest foreign-budget-converts-only-when-needed-and-fails-open-only-for-native-prices
  (let [calls (atom 0)
        rates (atom {:price-min 3050M :price-max 34800M :as-of "2026-12-11" :currency "USD"})
        rows [{"id" "native" "title" "Офис" "price" 400 "currency" "USD"}
              {"id" "kgs-low" "title" "Офис" "price" 3049 "currency" "KGS"}
              {"id" "kgs-min" "title" "Офис" "price" 3050 "currency" "KGS"}
              {"id" "kgs-max" "title" "Офис" "price" 34800 "currency" "KGS"}
              {"id" "kgs-high" "title" "Офис" "price" 34801 "currency" "KGS"}]]
    (with-redefs [fx/kgs-bounds (fn [& _] (swap! calls inc) @rates)
                  lalafo/get-json (feed rows)
                  jev/select-cards (fn [_ cards _] {:cards cards})]
      (let [result (search/search "офис" {:budget-override? true :price-min 35
                                           :price-max 400 :budget-currency "USD"})]
        (is (= ["native" "kgs-min" "kgs-max"] (mapv :id (:cards result))))
        (is (= 1 @calls))
        (is (= {:price 34800 :currency "KGS" :price-min 3050M :price-max 34800M
                :as-of "2026-12-11"} (:budget-comparison (last (:cards result))))))
      (reset! rates nil)
      (let [result (search/search "офис" {:budget-override? true :price-max 400 :budget-currency "USD"})]
        (is (= ["native"] (mapv :id (:cards result))))
        (is (= 4 (get-in result [:collection :fx-unavailable-skipped]))))
      (with-redefs [lalafo/get-json (feed (rest rows))]
        (is (= :unavailable (:search-status
                             (search/search "офис" {:budget-override? true :price-max 400
                                                     :budget-currency "USD"}))))))))
