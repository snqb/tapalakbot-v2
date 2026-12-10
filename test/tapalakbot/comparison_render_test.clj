(ns tapalakbot.comparison-render-test
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing]]
            [tapalakbot.listing-facts :as facts]
            [tapalakbot.render :as render]
            [tapalakbot.result-pages :as pages]
            [tapalakbot.result-store :as store]))

(deftest requested-fields-are-ordered-bounded-names
  (is (= ["ОЗУ" "Процессор" "Накопитель" "Видеокарта"]
         (facts/comparison-fields ["RAM: 64 GB" "ЦЕНА (сом)" {:field "cash"} " " "www.example.org"
                                   " RAM " "Оперативная память" "CPU" "Объем накопителя" "GPU" "Цвет"])))
  (is (= [] (facts/comparison-fields "RAM"))))

(deftest ordered-laptop-brief-and-warnings-in-both-representations
  (let [card {:title "Lenovo & Co" :url "https://lalafo.kg/ad/1?a=1&b=2" :price 32990 :currency "KGS"
              :desc "Включается.\nНо без кабеля не работает."
              :decision {:fit :possible :condition :damaged :risk :suspicious}
              :params [{:name "Объем накопителя" :value "256 ГБ"}
                       {:name "Процессор" :value "Intel Core i3"}
                       {:name "Оперативная память ОЗУ, RAM (ГБ)" :value "8 ГБ"}
                       {:name "Тип ноутбука" :value "Офисный"}]}
        context {:compare-by ["RAM" "CPU" "Накопитель" "GPU"]}]
    (doseq [mode [:rich :legacy]]
      (let [body (:content (pages/page [card] mode context 0))]
        (is (str/includes? body (str "Есть повреждение или неисправность · Проверить до оплаты · Неясно, подойдёт ли · "
                                     "«Включается. Но без кабеля не работает.» · "
                                     "ОЗУ: 8 ГБ · Процессор: Intel Core i3 · Накопитель: 256 ГБ")))
        (is (str/includes? body "href=\"https://lalafo.kg/ad/1?a=1&amp;b=2\">Lenovo &amp; Co</a>"))
        (is (re-find #"32[  ]990" body))
        (is (not (re-find #"Офисный|Видеокарта|ГБ ГБ" body)))))
    (is (= (render/render-results-rich [card]) (render/render-results-rich [card] {:compare-by []})))))

(deftest storage-video-memory-and-unstructured-claims-cannot-answer-ram
  (let [card {:title "Ноутбук с 64 ГБ" :desc "ОЗУ: 96 ГБ" :condition "used"
              :recommendation {:reason "ОЗУ 128 ГБ"} :year 2018
              :comparison-partial? true
              :params {"Объем накопителя" "512 ГБ" "Объем видеопамяти" "4 ГБ" "Память" "2 ТБ"}}
        show #(facts/comparison-brief card (facts/comparison-fields %))]
    (is (= "ОЗУ: нет данных в параметрах · Накопитель: 512 ГБ" (show ["RAM" "SSD" "Накопитель" "Год"])))
    (is (= "SSD: нет данных в параметрах" (show ["SSD"])))
    (is (nil? (show ["Точно 128 ГБ" "Несуществующая метка"])))
    (is (str/includes? (render/render-results-rich [card] {:compare-by ["RAM"]})
                       "Ноутбук с 64 ГБ</td><td valign=\"top\">ОЗУ: нет данных в параметрах</td>"))))

(deftest source-label-units-and-per-field-detail-precedence
  (let [plan (facts/comparison-fields ["Mileage" "Объем двигателя" "Год выпуска" "КПП"])
        card {:params {"Пробег" "110 км" "Год" 2005 "КПП" "Автомат"}
              :comparison-params [{"name" "Пробег (км.)" "value" "от 100 000 до 120 000"}
                                  {"name" "Объем двигателя" "value" "2.4"}
                                  {"name" "Коробка передач" "value" ""}]}]
    (is (= "Пробег: от 100 000 до 120 000 км · Объём двигателя: 2.4 · Год: 2005 · Коробка передач: Автомат"
           (facts/comparison-brief card plan)))
    (is (false? (facts/missing-comparison-fields? card plan)))
    (is (true? (facts/missing-comparison-fields? (dissoc card :comparison-params) plan)))
    (is (false? (facts/missing-comparison-fields? {} [])))
    (is (= "Пробег: 236546" (facts/comparison-brief {:params {"Пробег" "236546"}} ["Пробег"])))
    (is (= "Пробег: 150 000 км" (facts/comparison-brief {:params {"Пробег (км.)" "150 000 км"}} ["Пробег"])))))

(deftest arbitrary-category-needs-one-whole-owned-field
  (let [name "Материал & отделка" plan (facts/comparison-fields ["материал  & ОТДЕЛКА"])
        card {:title "Стул" :params [{:label name :values [{:name "Дуб"} {:name "Лён & хлопок"}]}]}
        show #(render/render-results-rich [%] {:compare-by plan})]
    (is (str/includes? (show card) "Материал &amp; отделка: Дуб, Лён &amp; хлопок"))
    (is (false? (facts/missing-comparison-fields? card plan)))
    (is (true? (facts/missing-comparison-fields? {:params {"Материал" "Кожа"}} plan)))
    (doseq [bad [nil "tg://user?id=123" "<b>bad</b>" "" {:id 500} (apply str (repeat 80 "я"))]]
      (testing (str "one unusable value invalidates the field: " (pr-str bad))
        (let [bad-card (update-in card [:params 0 :values] conj bad)]
          (is (true? (facts/missing-comparison-fields? bad-card plan)))
          (is (not (str/includes? (show bad-card) "Дуб"))))))))

(deftest cached-sort-keeps-fields-attached-to-the-original-listing
  (doseq [mode [:rich :legacy]]
    (let [owner (str (random-uuid))
          cards [{:title "Стол А" :price 100 :currency "KGS" :params {"Материал" "Ясень"}}
                 {:title "Стол Б" :price 200 :currency "KGS" :params {"Цвет" "Жёлтый" "Материал" "Орех"}}]
          {:keys [cursor-id cards context]} (first (store/cache-result-groups!
                                                    owner "столы" [{:result-group :direct :cards cards}]
                                                    {:compare-by ["Материал"] :sort-mode :price-asc}))]
      (try
        (let [first-page (pages/page cards mode context 0)]
          (store/bind-result-message! owner cursor-id 7 mode (:cards first-page) (:content first-page))
          (store/complete-result-delivery! owner cursor-id)
          (let [{:keys [content]} (store/prepare-result-view! owner cursor-id 7 {:sort :price-desc})]
            (is (re-find #"(?s)1\.</b> Стол Б.*?Материал: Орех.*?2\.</b> Стол А.*?Материал: Ясень" content))
            (is (not (str/includes? content "Жёлтый")))))
        (finally (swap! store/result-pools dissoc cursor-id))))))

(deftest page-budget-includes-comparison-text-and-escaping
  (let [cards (mapv #(hash-map :title (str "A" %) :params {"Материал" (apply str (repeat 32 "&"))}) (range 3))
        ctx {:compare-by ["Материал"]}
        pair (subvec cards 0 2)
        size (alength (.getBytes (render/render-results-rich pair ctx) "UTF-8"))
        opts (assoc ctx :prefix-html (apply str (repeat (- 32767 size) \x)))
        page (pages/page cards :rich opts 0)]
    (is (= pair (:cards page)))
    (is (= (render/render-results-rich pair opts) (:content page)))
    (is (thrown? clojure.lang.ExceptionInfo (render/render-results-rich cards opts)))))
