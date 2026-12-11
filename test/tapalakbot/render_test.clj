(ns tapalakbot.render-test
  (:require [clojure.test :refer :all]
            [clojure.string :as str]
            [tapalakbot.render :as r]))

;; ════════════════════ PRICE FORMATTING ════════════════════

(deftest test-format-price
  (is (= "25 000" (r/format-price 25000)))
  (is (= "1 234 567" (r/format-price 1234567)))
  (is (= "500" (r/format-price 500)))
  (is (= "1 000.50" (r/format-price 1000.50M)))
  (is (nil? (r/format-price nil))))

(defn- price-column [html]
  (mapv second (re-seq #"<t[hd] align=\"right\"[^>]*>([^<]*)</t[hd]>" html)))

(deftest currency-header-carries-the-unit-of-every-amount
  (doseq [[unit-a unit-b label] [["KGS" "kgs" "сом"] ["USD" "USD" "USD"]
                                 ["<A&B>" "<A&B>" "&lt;A&amp;B&gt;"]]]
    (let [card {:title "Модель" :price 1234.50M :currency unit-b :price-kgs 999999}
          html (r/render-results-rich [{:price 0 :currency unit-a} card])]
      (is (= [label "0" "1\u202f234.50"] (price-column html)))
      (is (= (str "1 234.50 " label) (r/format-money (:price card) (:currency card))))
      (is (str/includes? (r/render-card card) (str "<b>1 234.50 " label "</b>"))))))

(deftest mixed-or-incomplete-prices-keep-their-own-units
  (doseq [[other expected] [[{:price 1 :currency "USD"} "1 USD"]
                            [{:price 1 :currency "  "} "1 валюта не указана"]
                            [{:price 1} "1 валюта не указана"]
                            [{:price-kgs 123 :currency "KGS"} "Цена не указана"]
                            [{:price 1 :currency "A&B"} "1 A&amp;B"]]]
    (let [known {:price 7.50M :currency "KGS"}]
      (is (= ["Цена" "7.50 сом" expected]
             (price-column (r/render-results-rich [known other]))))
      (is (= ["Цена" expected "7.50 сом"]
             (price-column (r/render-results-rich [other known])))))))

(deftest quoted-rent-is-visible-but-never-becomes-a-price-cell
  (let [card {:title "Кабинет" :decision {:fit :possible :risk :rental_period_missing}
              :budget-text-evidence {:quote "цена 27000 сом" :currency "KGS" :amount 27000}}]
    (doseq [fields [[] ["Площадь"]]]
      (let [doc (r/render-results-rich [card] {:compare-by fields :result-group :possible})]
        (is (str/includes? doc "В описании: «цена 27000 сом»"))
        (is (str/includes? doc "за какой период"))
        (is (= ["Цена" "Цена не указана"] (price-column doc)))))))

(deftest source-titles-open-their-own-listings
  (let [cards [{:result-index 6 :title "Планшет <A> & B" :price 120.50M :currency "USD"
                :price-kgs 10340 :url "https://lalafo.kg/ad/1?a=1&b=2"
                :image "https://img.example/1.jpg" :images ["https://img.example/other.jpg"]
                :params {"Память" "128 ГБ"}
                :visual-evidence {:status :ok :observations [{:text "Фотоэтикетка"}]}
                :recommendation {:reason "Длинный разбор" :checks ["Проверить номер"]}}
               {:result-index 7 :title "Планшет B" :price 8000 :currency "KGS"
                :url "https://lalafo.kg/ad/2" :decision {:fit "possible" :condition "damaged"}}]
        html (r/render-results-rich cards {:pool-count 42 :sort-mode :price-desc
                                           :selection {:accepted-count 30}})
        [table footer] (str/split html #"</table>")]
    (is (= 1 (count (re-seq #"<table\b" html))))
    (is (str/starts-with? html "<p>6–7 из 42 · Цена ↓</p>"))
    (is (every? #(str/includes? table %) ["6." "7." "Планшет &lt;A&gt; &amp; B"
                                           "120.50 USD" "8\u202f000 сом" "128 ГБ"
                                           "повреждение" "Неясно, подойдёт ли"]))
    (is (not (re-find #"<img\b|img\.example|Фотоэтикетка|Длинный разбор|10340" table)))
    (is (re-find #">Вариант</th><th[^>]*>Кратко</th><th[^>]*>Цена</th>" table))
    (is (re-find #"Планшет &lt;A&gt; &amp; B</a></td><td[^>]*>Память: 128 ГБ</td>" table))
    (is (= [["6" "https://lalafo.kg/ad/1?a=1&amp;b=2" "Планшет &lt;A&gt; &amp; B"]
            ["7" "https://lalafo.kg/ad/2" "Планшет B"]]
           (mapv rest (re-seq #"<td[^>]*><b>(\d+)\.</b> <a href=\"([^\"]+)\">([^<]+)</a></td>" table))))
    (is (not (re-find #"<a\b|Открыть|<img\b|Фотоэтикетка|Длинный разбор|Проверить номер" footer)))
    (is (str/includes? footer "<details><summary>Как отбирали</summary><p>30 ближе к запросу."))
    (is (str/starts-with? (r/render-card (first cards))
                          "<a href=\"https://lalafo.kg/ad/1?a=1&amp;b=2\">Планшет &lt;A&gt; &amp; B</a>"))))

(deftest group-header-distinguishes-size-from-global-numbers
  (let [opts {:result-group :possible :pool-count 39 :group-start 20 :sort-mode :price-desc}
        cards (mapv #(hash-map :result-index % :title "Швейная машина") (range 20 59))]
    (is (str/starts-with? (r/render-results-rich cards opts)
                          "<p><b>С оговорками: 39</b> · Цена ↓</p>"))
    (is (str/starts-with? (r/render-results-rich (subvec cards 12) opts)
                          "<p><b>С оговорками: 39</b> · № 32–58 · Цена ↓</p>"))
    (is (str/starts-with? (r/render-results-rich [(peek cards)] opts)
                          "<p><b>С оговорками: 39</b> · № 58 · Цена ↓</p>"))
    (let [html (r/render-results-rich [{:title "Швейная машина"}]
                                      {:result-group :direct :group-start 20 :pool-count 1})]
      (is (str/starts-with? html "<p><b>Подходят под запрос: 1</b></p>"))
      (is (str/includes? html "<b>20.</b> Швейная машина</td>")))))

(deftest missing-values-are-not-invented
  (let [html (r/render-results-rich [{:price 1000 :currency nil :url "javascript:alert(1)"}
                                     {:title "Б" :price nil :price-kgs 18000}])]
    (is (str/includes? html "1\u202f000 валюта не указана"))
    (is (str/includes? html "Цена не указана"))
    (is (not (re-find #"KGS|сом|<a\b|18 000|<details\b" html)))))

(deftest safety-comes-before-benign-source-labels-and-advisor-prose
  (let [qualified "Включается, но стежок не проверен."
        card {:condition "new" :title "Швейная машина" :desc qualified
              :decision {:fit :possible :condition :damaged :risk :suspicious}
              :recommendation {:reason "Работает."}}
        html (r/render-results-rich [card])]
    (doseq [rendered [html (r/render-card card)]]
      (is (every? #(str/includes? rendered %) ["повреждение" "Проверить до оплаты" "Неясно, подойдёт ли"]))
      (is (not (re-find #"Работает\.|Новое" rendered))))
    (is (str/includes? (r/render-results-rich [(dissoc card :decision :recommendation)])
                       qualified)))
  (let [html (r/render-results-rich [{:title "Телефон" :decision {:condition :unknown}}])]
    (is (str/includes? html "Состояние не указано"))))

(deftest page-planning-counts-escaped-targets-and-trusted-prefix
  (let [url (str "https://lalafo.kg/ad/?" (apply str (repeat 1800 "&")))
        cards (mapv #(hash-map :result-index % :title (str "Товар " %) :url (str url %)) (range 1 8))
        opts {:prefix-html (str "<p>" (apply str (repeat 5000 "я")) "</p>") :pool-count 7}
        {page :cards html :content} (r/result-page cards opts)]
    (is (= (subvec cards 0 2) page))
    (is (every? true? (map identical? page cards)))
    (is (str/starts-with? html (:prefix-html opts)))
    (is (< (alength (.getBytes html "UTF-8")) 32768))
    (is (= 2 (count (re-seq #"<a href=" html))))
    (is (thrown? clojure.lang.ExceptionInfo (r/render-results-rich (take 3 cards) opts)))
    (is (thrown? clojure.lang.ExceptionInfo
                 (r/result-page [(assoc (first cards) :url (str url url url url))] opts)))
    (is (thrown? clojure.lang.ExceptionInfo
                 (r/result-page cards {:prefix-html (apply str (repeat 499 "<p>x</p>"))})))
    (is (thrown? clojure.lang.ExceptionInfo
                 (r/render-results-rich [] {:prefix-html (apply str (repeat 499 "<p>x</p>"))})))))

(deftest all-originals-in-one-document-when-they-fit
  (let [cards (mapv #(hash-map :title (str "A" %) :desc (apply str (repeat 5000 "🙂"))
                               :url (str "https://lalafo.kg/ad/" %)
                               :recommendation {:checks ["Проверка"]}) (range 1 21))
        {page :cards html :content} (r/result-page cards {})]
    (is (= 20 (count page)))
    (is (every? true? (map identical? page cards)))
    (is (= (mapv :url cards)
           (mapv second (re-seq #"<a href=\"([^\"]+)\">A\d+</a>" html))))))

(deftest full-pool-splits-only-at-a-physical-limit
  (let [cards (mapv (fn [i] {:result-index i :price 1000.50M :currency "KGS"
                             :title (str "Объявление " i) :url (str "https://lalafo.kg/ad/" i)})
                    (range 1 201))
        opts {:pool-count 200}]
    (loop [remaining cards delivered []]
      (if (empty? remaining)
        (is (every? true? (map identical? cards delivered)))
        (let [{page :cards html :content} (r/result-page remaining opts)
              n (count page)]
          (is (pos? n))
          (is (= (mapv :result-index page)
                 (mapv (comp parse-long second) (re-seq #"<b>(\d+)\.</b> <a href=" html))))
          (is (= "сом" (first (price-column html))))
          (when (< n (count remaining))
            (is (thrown? clojure.lang.ExceptionInfo
                         (r/render-results-rich (subvec remaining 0 (inc n)) opts))))
          (recur (subvec remaining n) (into delivered page)))))))

(deftest whole-seller-statements-survive-long-descriptions
  (let [qualified "Включается.\nНо без кабеля не работает."
        filler (apply str (repeat 10 "Подробная история продажи. "))
        card {:title "Модель" :description (str qualified "\n\n" filler)
              :decision {:risk :suspicious} :recommendation {:reason "Без дефектов."}}
        html (r/render-results-rich [card])]
    (is (str/includes? html "Проверить до оплаты · «Включается. Но без кабеля не работает.»"))
    (is (not (str/includes? html "Без дефектов")))
    (is (not (str/includes? html "история продажи"))))
  (let [filler (apply str (repeat 6 "Очень долго лежал на складе, "))
        ending "Остался один кабель. Но его не проверяли."
        html (r/render-results-rich [{:desc (str filler "в коробке. " ending)}])]
    (is (str/includes? html (str "«" ending "»")))
    (is (not (str/includes? html filler))))
  (let [claim "Работает, но только от сети"
        html (r/render-results-rich [{:title "Модель" :desc (str claim ", " (apply str (repeat 100 \а)))}
                                     {:title "Пусто" :recommendation {:reason "Выгодная покупка"}}])]
    (is (not (str/includes? html "Работает")))
    (is (not (str/includes? html "Выгодная покупка")))
    (is (= 2 (count (re-seq #"<td[^>]*>—</td>" html))))))

(deftest seller-keyword-tail-is-not-an-item-description
  (let [title "Планшет, память 128 ГБ"
        opening "Продаю iPad 5 поколения на 128гб"
        prose (apply str (repeat 4 "Описание использования. "))
        note (fn [desc] (r/render-results-rich [{:title title :desc desc}]))]
    (is (str/includes? (note (str opening "\n" prose "\n\nnike spider man")) opening))
    (is (not (str/includes? (note (str prose "\n\nnike spider man")) "nike spider man")))
    (is (not (str/includes? (note (str opening "\nно объём не подтверждён. " prose)) opening)))))

(deftest a-longer-prefix-can-introduce-a-caption-and-fit
  (let [prefix (str "M" (apply str (repeat 400 "A")) "1, 128 ГБ, ")
        cards (mapv #(hash-map :title (str prefix %1) :url (str "https://lalafo.kg/ad/?a=&b=" %2))
                    ["Белый" "Белый" "Синий"] [1 2 3])
        group {:result-group :possible :pool-count 3 :group-start 20}
        bytes (alength (.getBytes (r/render-results-rich cards group) "UTF-8"))
        opts (assoc group :prefix-html (apply str (repeat (- 32767 bytes) \x)))]
    (is (thrown? clojure.lang.ExceptionInfo (r/render-results-rich (take 2 cards) opts)))
    (let [{page :cards html :content} (r/result-page cards opts)]
      (is (= cards page))
      (is (= 32767 (alength (.getBytes html "UTF-8")))))
    (is (thrown? clojure.lang.ExceptionInfo
                 (r/render-results-rich cards (update opts :prefix-html str "x"))))))

(deftest exact-subject-and-intact-differences
  (let [prefix "IPhone 13, Б/у, 128 ГБ"
        variants ["Белый, Чехол, 100 %" "Синий, 87 %" "Midnight, Чехол, 70 %"
                  "Синий, 87 %" "Midnight, В рассрочку, 88 %"]
        cards (mapv #(hash-map :title (str prefix ", " %1)
                               :condition "used" :url (str "https://lalafo.kg/ad/" %2)) variants (range))
        html (r/render-results-rich cards)]
    (is (= 1 (count (re-seq #"IPhone 13" html))))
    (is (= 1 (count (re-seq #"Б/у" html))))
    (is (str/includes? html (str "<caption>" prefix "</caption>")))
    (doseq [[i suffix] (map-indexed vector variants)]
      (is (str/includes? html (str "<b>" (inc i) ".</b> <a href=\"https://lalafo.kg/ad/" i "\">"
                                   suffix "</a></td>")))))
  (let [html (r/render-results-rich [{:title "Планшет, Apple, память 64 ГБ, Wi-Fi"
                                      :brand "Apple" :params {"Память" "64 ГБ"}}
                                     {:title "Планшет, Apple, память 32 ГБ, Wi-Fi"
                                      :condition "не включается после зарядки"
                                      :decision {:condition :damaged :risk :price_conflict}}])]
    (is (str/includes? html "<caption>Планшет, Apple</caption>"))
    (is (not (str/includes? html "Память: 64 ГБ")))
    (is (not (str/includes? html "Марка: Apple")))
    (is (str/includes? html "не включается после зарядки · Есть повреждение или неисправность · Цена или валюта расходится с описанием"))))

(deftest unstructured-and-incomplete-titles-stay-together
  (doseq [titles [["Работает, но только от сети" "Работает, если заменить плату"]
                  ["Телефон включается, 10 минут" "Телефон включается, 20 минут"]
                  ["IPhone 13, Б/у, 128 ГБ, но экран разбит" "IPhone 13, Б/у, 128 ГБ, без дефектов"]
                  ["Планшет, Apple" "Планшет, Apple, память 64 ГБ"]
                  ["Планшет, Apple, память 64 ГБ" "Планшет, Apple, память 64 ГБ"]
                  ["IPhone 13, Б/у, 128 ГБ, Белый" "IPhone 13,  Б/у, 128 ГБ, Синий"]]]
    (let [html (r/render-results-rich (mapv #(hash-map :title %) titles))]
      (doseq [[i title] (map-indexed vector titles)]
        (is (str/includes? html (str "<b>" (inc i) ".</b> " title)))))))

(deftest qualified-facts-are-not-interchangeable
  (let [html (r/render-results-rich [{:title "Почти новое" :condition "new"}
                                     {:title "Телефон, 128 ГБ" :params {"Карта в комплекте" "128 ГБ"}}
                                     {:title "Без фото" :condition "unknown" :decision {:condition "damaged"}}])]
    (is (not (str/includes? html ">Новое<")))
    (is (str/includes? html "Карта в комплекте: 128 ГБ"))
    (is (str/includes? html "Есть повреждение или неисправность · Состояние не указано"))))

(deftest planner-recomputes-context-for-the-delivered-prefix
  (let [cards (mapv (fn [title currency] {:title title :price 4200 :currency currency})
                    ["Планшет, Apple, память 32 ГБ" "Планшет, Apple, память 64 ГБ"
                     "Планшет, Apple, память 128 ГБ" "Планшет, Apple, память 256 ГБ"
                     "Чехол отдельно"]
                    ["KGS" "KGS" "KGS" "KGS" "USD"])
        four (subvec cards 0 4)
        ;; Precisely enough space for four titles and their shared price unit.
        room (- 32767 (alength (.getBytes (r/render-results-rich four) "UTF-8")))
        opts {:prefix-html (apply str (repeat room \x))}
        {page :cards html :content} (r/result-page cards opts)]
    (is (= four page))
    (is (every? true? (map identical? four page)))
    (is (str/includes? html "<caption>Планшет, Apple</caption>"))
    (is (= ["сом" "4\u202f200" "4\u202f200" "4\u202f200" "4\u202f200"]
           (price-column html)))
    (is (thrown? clojure.lang.ExceptionInfo (r/render-results-rich cards opts)))))
