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

(deftest one-passive-table-with-numbered-links-and-no-photos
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
        [table actions] (str/split html #"</table>")]
    (is (= 1 (count (re-seq #"<table\b" html))))
    (is (every? #(str/includes? table %) ["6–7 из 42" "6." "7." "Планшет &lt;A&gt; &amp; B"
                                           "120.50 USD" "8 000 сом" "128 ГБ"
                                           "повреждение" "Соответствие не подтверждено"]))
    (is (not (re-find #"<a\b|<img\b|img\.example|Фотоэтикетка|Длинный разбор|10340" table)))
    (is (= [["https://lalafo.kg/ad/1?a=1&amp;b=2" "6"] ["https://lalafo.kg/ad/2" "7"]]
           (mapv rest (re-seq #"<a href=\"([^\"]+)\">№(\d+)</a>" actions))))
    (is (not (re-find #"<img\b|img\.example|Фотоэтикетка|Длинный разбор|Проверить номер" actions)))
    (is (str/includes? actions "<details><summary>Как отбирали</summary><p>30 ближе к запросу."))))

(deftest missing-values-are-not-invented
  (let [html (r/render-results-rich [{:price 1000 :currency nil :url "javascript:alert(1)"}
                                     {:title "Б" :price nil :price-kgs 18000}])]
    (is (str/includes? html "1 000 валюта не указана"))
    (is (str/includes? html "Цена не указана"))
    (is (not (re-find #"KGS|сом|<a\b|18 000|<details\b" html)))))

(deftest safety-comes-before-benign-source-labels-and-advisor-prose
  (let [qualified "Включается, но стежок не проверен."
        card {:condition "new" :title "Швейная машина" :desc qualified
              :decision {:fit :possible :condition :damaged :risk :suspicious}
              :recommendation {:reason "Работает."}}
        html (r/render-results-rich [card])]
    (doseq [rendered [html (r/render-card card)]]
      (is (every? #(str/includes? rendered %) ["повреждение" "Проверить до оплаты" "не подтверждено"]))
      (is (not (re-find #"Работает\.|Новое" rendered))))
    (is (str/includes? (r/render-results-rich [(dissoc card :decision :recommendation)])
                       qualified)))
  (let [html (r/render-results-rich [{:title "Телефон" :decision {:condition :unknown}}])]
    (is (str/includes? html "Состояние не указано"))))

(deftest page-planning-counts-escaped-targets-and-trusted-prefix
  (let [url (str "https://lalafo.kg/ad/?" (apply str (repeat 1800 "&")))
        cards (mapv #(hash-map :result-index % :title (str "Товар " %) :url (str url %)) (range 1 8))
        opts {:prefix-html (str "<p>" (apply str (repeat 5000 "я")) "</p>") :pool-count 7}
        page (r/result-page cards opts)
        html (r/render-results-rich page opts)]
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

(deftest five-originals-not-five-projections
  (let [cards (mapv #(hash-map :title (str "A" %) :desc (apply str (repeat 5000 "🙂"))
                               :recommendation {:checks ["Проверка"]}) (range 8))
        page (r/result-page cards {})]
    (is (= (subvec cards 0 5) page))
    (is (every? true? (map identical? page cards)))
    (is (thrown? clojure.lang.ExceptionInfo (r/render-results-rich cards)))))
