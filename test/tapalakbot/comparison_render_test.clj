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
                                     "«Включается. Но без кабеля не работает.»"
                                     (if (= :rich mode)
                                       "; 8 ГБ · Intel Core i3 · 256 ГБ"
                                       " · ОЗУ: 8 ГБ · Процессор: Intel Core i3 · Накопитель: 256 ГБ"))))
        (when (= :rich mode)
          (is (str/includes? body "<th align=\"left\">ОЗУ · Процессор · Накопитель</th>")))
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
                       "Ноутбук с 64 ГБ</td><td valign=\"top\">—</td>"))))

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
    (is (str/includes? (show card) "<th align=\"left\">Материал &amp; отделка</th>"))
    (is (str/includes? (show card) "<td valign=\"top\">Дуб, Лён &amp; хлопок</td>"))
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
            (is (re-find (if (= mode :rich)
                           #"(?s)>Материал</th>.*?1\.</b> Стол Б</td><td[^>]*>Орех</td>.*?2\.</b> Стол А</td><td[^>]*>Ясень</td>"
                           #"(?s)1\.</b> Стол Б.*?Материал: Орех.*?2\.</b> Стол А.*?Материал: Ясень")
                         content))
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

(deftest sparse-fields-have-trustworthy-positions
  (let [cards [{:title "A" :params {"Накопитель" "64" "Материал" "Сталь · алюминий"}}
               {:title "B" :params {"ОЗУ" "64" "Материал" "—"}}
               {:title "C"}]
        html (render/render-results-rich cards {:compare-by ["RAM" "Несуществующая метка" "Материал" "Storage"]})]
    (is (str/includes? html "<th align=\"left\">ОЗУ · Материал · Накопитель</th>"))
    (is (not (str/includes? (str/lower-case html) "несуществующая")))
    (is (str/includes? html " A</td><td valign=\"top\">— · «Сталь · алюминий» · 64</td>"))
    (is (str/includes? html " B</td><td valign=\"top\">64 · «—» · —</td>"))
    (is (str/includes? html " C</td><td valign=\"top\">—</td>"))
    (is (str/includes? html "— нет данных"))))

(deftest a-group-heading-does-not-establish-every-rows-warning
  (let [ctx {:result-group :possible :compare-by ["RAM"]}
        card {:params {"ОЗУ" "8 ГБ"} :decision {:fit :possible :condition :damaged}}
        same (render/render-results-rich [card card] ctx)
        mixed (render/render-results-rich [card (dissoc card :decision)] ctx)]
    (is (= 1 (count (re-seq #"Могут не подойти" same))))
    (is (= 2 (count (re-seq #"<br/>Есть повреждение или неисправность</td>" same))))
    (is (not (str/includes? mixed "Могут не подойти")))
    (is (str/includes? mixed "<br/>Есть повреждение или неисправность · Неясно, подойдёт ли</td>"))
    (is (= 1 (count (re-seq #"8 ГБ" mixed))))
    (is (str/includes? mixed "<b>2.</b> Объявление</td>"))))

(deftest hidden-later-row-cannot-supply-the-page-key
  (let [cards [{:title "A" :params {"Накопитель" 128}}
               {:title "B" :params {"ОЗУ" 8}}
               {:title "C" :params {"Материал & цвет" "Дуб"}}]
        pair (subvec cards 0 2)
        ctx {:compare-by ["RAM" "Материал & цвет" "Storage"]}
        bytes (alength (.getBytes (render/render-results-rich pair ctx) "UTF-8"))
        opts (assoc ctx :prefix-html (apply str (repeat (- 32767 bytes) \x)))
        {:keys [cards content]} (pages/page cards :rich opts 0)]
    (is (= pair cards))
    (is (= 32767 (alength (.getBytes content "UTF-8"))))
    (is (= (render/render-results-rich pair opts) content))
    (is (not (str/includes? content "Материал")))))

(deftest numbered-condition-key-preserves-who-and-what-is-unknown
  (let [ctx {:compare-by ["Год"] :group-start 12}
        unknown {:title "A" :decision {:condition :unknown} :params {"Год" 2002}}
        known {:title "B" :decision {:condition :used} :params {"Год" 2005}}
        damaged {:title "C" :condition "unknown" :desc "Работает только от сети."
                 :decision {:condition :damaged :risk :suspicious} :params {"Год" 2004}}
        cards [unknown known damaged]
        mixed (render/render-results-rich cards ctx)
        all (render/render-results-rich [unknown damaged] ctx)
        once (render/render-results-rich [unknown known] ctx)]
    (is (= 1 (count (re-seq #"\* Состояние не указано" mixed))))
    (is (= ["12" "14"] (mapv second (re-seq #"<b>(\d+)\.</b>\*" mixed))))
    (is (str/includes? mixed "Есть повреждение или неисправность · Проверить до оплаты · «Работает только от сети.»; 2004"))
    (is (str/includes? all "У всех: состояние не указано"))
    (is (not (str/includes? all "</b>*")))
    (is (str/includes? once ">Состояние не указано; 2002</td>"))
    (is (not (str/includes? once "</b>*")))
    (doseq [plain [(render/render-results-rich cards) (:content (pages/page cards :legacy ctx 0))]]
      (is (= 2 (count (re-seq #"Состояние не указано" plain))))
      (is (not (str/includes? plain "</b>*"))))))

(deftest a-hidden-known-row-does-not-mark-an-entirely-unknown-page
  (let [u {:title "A" :decision {:condition :unknown} :params {"Год" 2002}}
        cards [u u (dissoc u :decision)]
        ctx {:compare-by ["Год"]}
        pair (subvec cards 0 2)
        bytes (alength (.getBytes (render/render-results-rich pair ctx) "UTF-8"))
        opts (assoc ctx :prefix-html (apply str (repeat (- 32767 bytes) \x)))
        fitted (pages/page cards :rich opts 0)]
    (is (= pair (:cards fitted)))
    (is (= (render/render-results-rich pair opts) (:content fitted)))
    (is (str/includes? (:content fitted) "У обоих: состояние не указано · Год 2002"))
    (is (thrown? clojure.lang.ExceptionInfo (render/render-results-rich cards opts)))))

(deftest title-attributes-are-either-local-or-shared-by-the-entire-page
  (let [car (fn [model year engine fuel]
              {:title (str "Toyota " model ": " year " г., " engine " л, Автомат, " fuel ", Седан")
               :model model :params {"Год" year "Коробка передач" "Автомат"}
               :url (str "https://lalafo.kg/ad/" year)})
        a (car "Camry" 2002 "2.4" "Бензин")
        b (car "Camry" 2004 "3" "Газ-бензин (ГБО)")
        other (car "Windom" 2005 "3.3" "Газ")
        prose {:title "Toyota Camry: 2006 г., но мотор не работает" :model "Camry"}
        opts {:compare-by ["Год" "КПП"]}
        pair (render/render-results-rich [a b] opts)
        mixed (render/render-results-rich [a b other prose] opts)]
    (is (= 1 (count (re-seq #"Toyota Camry" pair))))
    (is (= 1 (count (re-seq #"Седан" pair))))
    (is (str/includes? pair "<caption>Toyota Camry · У всех: Седан · Коробка передач Автомат</caption>"))
    (is (str/includes? pair "href=\"https://lalafo.kg/ad/2002\">2.4 л, Бензин</a></td><td valign=\"top\">2002</td>"))
    (is (str/includes? pair "href=\"https://lalafo.kg/ad/2004\">3 л, Газ-бензин (ГБО)</a>"))
    (is (not (str/includes? mixed "<caption>")))
    (is (str/includes? mixed ">Toyota Windom: 3.3 л, Газ, Седан</a>"))
    (is (str/includes? mixed (:title prose)))
    (is (str/includes? (render/render-card a ["Год" "Коробка передач"]) (:title a)))))

(deftest fully-represented-titles-still-have-a-meaningful-source-link
  (let [card {:title "Toyota Camry: 2004 г." :model "Camry" :params {"Год" 2004}
              :url "https://lalafo.kg/ad/first"}
        html (render/render-results-rich [card (assoc card :url "https://lalafo.kg/ad/second")]
                                         {:compare-by ["Год"]})]
    (is (= ["first" "second"]
           (mapv second (re-seq #"href=\"https://lalafo.kg/ad/(\w+)\">Toyota Camry</a>" html))))
    (is (str/includes? html "<caption>У обоих: Год 2004</caption>"))
    (is (= 1 (count (re-seq #"2004" html))))))

(deftest all-shared-facts-leave-the-seller-warning-with-its-listing
  (let [params {"Материал & отделка" "Лён · хлопок" "Кант" "—"}
        a {:title "Плед А" :url "https://lalafo.kg/ad/1" :price 800 :currency "KGS" :params params}
        b (assoc a :title "Плед Б" :url "https://lalafo.kg/ad/2" :price 10 :currency "USD"
                 :desc "Чистый.\nНо без бахромы." :decision {:condition :unknown})
        plan ["Материал & отделка" "Кант"]
        html (render/render-results-rich [a b] {:compare-by plan})]
    (is (str/includes? html "<caption>У обоих: Материал &amp; отделка «Лён · хлопок» · Кант «—»</caption>"))
    (is (str/includes? html ">Вариант</th><th align=\"right\">Цена</th>"))
    (is (str/includes? html "<b>1.</b> <a href=\"https://lalafo.kg/ad/1\">Плед А</a></td>"))
    (is (str/includes? html "<b>2.</b> <a href=\"https://lalafo.kg/ad/2\">Плед Б</a><br/>Состояние не указано · «Чистый. Но без бахромы.»</td>"))
    (is (every? #(str/includes? html %) [">800 сом</td>" ">10 USD</td>"]))
    (is (not (str/includes? html "нет данных")))
    (let [legacy (:content (pages/page [a b] :legacy {:compare-by plan} 0))]
      (is (= 2 (count (re-seq #"Материал &amp; отделка: Лён · хлопок · Кант: —" legacy))))
      (is (str/includes? legacy "Состояние не указано · «Чистый. Но без бахромы.»")))))

(deftest differences-keep-their-key-and-zero-is-not-a-hole
  (let [cards [{:title "A" :params {"Цвет" "Белый" "Год" 0 "Марка" "А"}}
               {:title "B" :params {"Цвет" "Белый" "Марка" "Б"}}
               {:title "C" :params {"Цвет" "Белый" "Год" 0}}]
        html (render/render-results-rich cards {:compare-by ["Цвет" "Год" "Марка"]})]
    (is (str/includes? html "<caption>У всех: Цвет Белый</caption>"))
    (is (str/includes? html ">Год · Марка</th>"))
    (is (every? #(str/includes? html %) [">0 · А</td>" ">— · Б</td>" ">0 · —</td>"]))
    (is (str/includes? html "— нет данных"))))

(deftest intact-two-column-page-is-not-pruned-at-three-column-capacity
  (let [cards (mapv (fn [i] {:title (str "A" i) :url (str "https://lalafo.kg/ad/" i)
                             :params {"Материал" "Дуб"}}) (range 98))
        opts {:compare-by ["Материал"] :prefix-html "<p>1</p><p>2</p><p>3</p>"}
        {:keys [content] delivered :cards} (render/result-page cards opts)]
    (is (= cards delivered))
    (is (= content (render/render-results-rich cards opts)))
    ;; The intact page uses the last allowed opening element. Moving one
    ;; warning below its link adds a real <br/>, so the last listing must wait.
    (let [warned (assoc-in cards [0 :decision :condition] :unknown)]
      (is (= (pop warned) (:cards (render/result-page warned opts))))
      (is (thrown? clojure.lang.ExceptionInfo (render/render-results-rich warned opts))))))
