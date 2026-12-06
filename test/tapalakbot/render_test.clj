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

;; ════════════════════ TIER ASSIGNMENT ════════════════════

(deftest test-assign-tier
  (is (= :great (r/assign-tier 20000 35000)))    ;; 57% of avg
  (is (= :good (r/assign-tier 30000 35000)))     ;; 86% of avg
  (is (= :premium (r/assign-tier 50000 35000)))  ;; 143% of avg
  (is (nil? (r/assign-tier nil 35000)))
  (is (nil? (r/assign-tier 25000 nil))))

(deftest test-tier-emoji
  (is (= "🔥" (r/tier-emoji :great)))
  (is (= "💰" (r/tier-emoji :good)))
  (is (= "💎" (r/tier-emoji :premium)))
  (is (= "•" (r/tier-emoji nil))))

;; ════════════════════ CARD RENDERING ════════════════════

(deftest test-render-card
  (let [card {:title "iPhone 13 128GB" :price 25000 :currency "KGS"
              :url "https://lalafo.kg/123" :tier :good :condition "хороший"}
        html (r/render-card card)]
    (is (str/includes? html "iPhone 13 128GB"))
    (is (str/includes? html "25 000 сом"))
    (is (str/includes? html "lalafo.kg"))
    (is (str/includes? html "href="))
    (is (str/includes? html "хороший"))))

(deftest test-render-card-no-url
  (let [html (r/render-card {:title "Test" :price 100 :tier :great})]
    (is (str/includes? html "Test"))
    (is (str/includes? html "100"))
    (is (not (str/includes? html "href=")))))

(deftest test-render-card-with-year-mileage
  (let [html (r/render-card {:title "Hyundai Solaris" :price 800000 :year 2020
                             :mileage 45000 :city "Бишкек" :tier :good})]
    (is (str/includes? html "2020"))
    (is (str/includes? html "45 000"))
    (is (str/includes? html "Бишкек"))))

;; ════════════════════ REPLY RENDERING ════════════════════

(deftest test-render-reply-shortlist
  (let [reply {:mode :shortlist
               :intro "Нашёл 3 варианта"
               :cards [{:title "A" :price 100 :url "http://a.com" :tier :great}
                       {:title "B" :price 200 :url "http://b.com" :tier :good}]
               :cta "Хотите ещё?"
               :assumptions ["Цены в сомах"]}
        html (r/render-reply reply)]
    (is (str/includes? html "Нашёл 3 варианта"))
    (is (str/includes? html "🔥"))        ;; great tier
    (is (str/includes? html "💰"))        ;; good tier
    (is (str/includes? html "Хотите ещё?"))
    (is (str/includes? html "Цены в сомах"))))

(deftest test-render-reply-error
  (is (str/includes? (r/render-reply {:mode :error}) "❌")))

(deftest test-render-reply-no-results
  (is (str/includes? (r/render-reply {:mode :no-results}) "🔍")))

(deftest test-render-reply-clarify
  (is (str/includes? (r/render-reply {:mode :clarify}) "❗")))

(deftest test-render-reply-vector-assumptions
  (let [html (r/render-reply {:mode :shortlist :intro "Hi"
                              :assumptions ["a" "b" "c"]})]
    (is (str/includes? html "a · b · c"))))

(deftest agent-markdown-is-normalized-for-telegram-html
  (let [markdown (str "| Показатель | Значение |\n"
                      "| --- | --- |\n"
                      "| Диапазон цен | 100 500 — 118 000 сом |\n\n"
                      "🏆 [MacBook Pro](https://lalafo.kg/ad/1) — ==100 500 сом==")
        html (r/strip-markdown markdown)]
    (is (str/includes? html "<pre>"))
    (is (str/includes? html "<a href='https://lalafo.kg/ad/1'>MacBook Pro</a>"))
    (is (str/includes? html "<b>100 500 сом</b>"))
    (is (not (str/includes? html "| ---")))
    (is (not (str/includes? html "==")))))

(deftest every-result-keeps-its-own-photo-facts-and-action
  (let [cards (mapv (fn [n]
                      {:title (str "MacBook " n)
                       :price 8000 :currency "KGS" :platform :lalafo
                       :image (if (odd? n) "not-a-photo" nil)
                       :images [(str "https://img.example/" n ".jpg")]
                       :desc (str "Продаю с зарядкой " n ".")
                       :params [["Память" (str n " ГБ")]]
                       :url (str "https://lalafo.kg/ad/" n)})
                    (range 1 10))
        html (r/render-results-rich cards)
        sections (rest (str/split html #"<h3>"))]
    (is (= 9 (count sections)))
    (is (not (str/includes? html "slideshow")))
    (doseq [[card section] (map vector cards sections)]
      (is (str/includes? section (first (:images card))))
      (is (= 1 (count (re-seq #"<img " section))))
      (is (str/includes? section "<b>Продавец:</b>"))
      (is (str/includes? section (:desc card)))
      (is (str/includes? section (get-in card [:params 0 1])))
      (is (str/includes? section "</table>"))
      (is (< (.indexOf section "</table>") (.indexOf section (:url card)))))))

(deftest sparse-card-shows-a-second-whole-seller-statement
  (let [qualified "Прямая строчка работает, обратный ход не проверял."
        html (r/render-results-rich [{:title "Швейная машина" :price 5000 :currency "KGS"
                                      :desc (str "Продаю машинку\n" qualified "\nСамовывоз.")}])]
    (is (str/includes? html (str "<b>Продавец:</b> Продаю машинку. " qualified)))))

(deftest overflow-characteristics-remain-available-in-their-own-card
  (let [params (mapv #(vector (str "Поле " %) (str "Значение " %)) (range 1 12))
        reason (str "По словам продавца, комплект полный. " (apply str (repeat 15 "Описание. "))
                    "По фото наличие блока питания не подтверждено.")
        html (r/render-results-rich [{:title "Терминал" :params params
                                      :recommendation {:reason reason :checks ["Сверить серийный номер."]}}])]
    (is (str/includes? html reason))
    (is (str/includes? html "Сверить серийный номер."))
    (is (< (.indexOf html "Значение 1") (.indexOf html "<details>")
           (.indexOf html "Значение 10")))
    (is (every? #(str/includes? html (str (second %) "</td>")) params))))

(deftest oversized-cards-paginate-without-dropping-links-or-cutting-claims
  (let [reason (apply str (repeat 2000 "я"))
        cards (mapv (fn [n]
                      {:result-index (+ 40 n) :id n :title (str "Модель №" n)
                       :url (str "https://lalafo.kg/ad/" n)
                       :recommendation {:reason reason :checks ["Наличие не подтверждено."]}})
                    (range 25))
        opts {:prefix-html "<p>Уведомление</p>" :pool-count 25 :sort-mode :relevance}
        first-page (r/result-page cards opts)]
    (is (< 0 (count first-page) 20))
    (is (= (subvec cards 0 (count first-page)) first-page))
    (is (thrown? clojure.lang.ExceptionInfo (r/render-results-rich cards opts)))
    (loop [remaining cards]
      (when (seq remaining)
        (let [page (r/result-page remaining opts) html (r/render-results-rich page opts)]
          (is (seq page))
          (is (< (alength (.getBytes html "UTF-8")) 32768))
          (is (< (count (re-seq #"<[a-z]" html)) 500))
          (is (str/starts-with? html (:prefix-html opts)))
          (is (= (mapv :url page) (mapv second (re-seq #"<a href=\"([^\"]+)\"" html))))
          (doseq [card page] (is (str/includes? html (str "<h3>" (:result-index card) ". "))))
          (when (seq page) (recur (subvec remaining (count page)))))))))

(deftest pathological-singleton-is-readable-without-mutating-its-source
  (let [many (mapv (fn [n] [(str "Характеристика " n) (apply str (repeat 80 "🙂"))]) (range 400))
        card {:result-index 23 :title "Большой источник" :params many
              :url "https://lalafo.kg/ad/large" :image "https://img.example/original.jpg"}
        page (r/result-page [card] {}) html (r/render-results-rich page)]
    (is (= [card] page))
    (is (< (alength (.getBytes html "UTF-8")) 32768))
    (is (< (count (re-seq #"<[a-z]" html)) 500))
    (is (every? #(str/includes? html %) [(:url card) (:image card) "23. Большой источник"
                                        "Характеристика 0" "не полностью"]))))

(deftest missing-currency-is-not-labelled-as-kgs
  (let [html (r/render-results-rich [{:title "Товар" :price 1000 :currency nil}])]
    (is (not (re-find #"KGS|сом" html)))))

(deftest native-results-hide-selection-counters-in-details
  (let [html (r/render-results-rich
              [{:title "Вариант" :price 1000 :currency "KGS"
                :url "https://lalafo.kg/ad/1"
                :decision {:fit :direct}}]
              {:pool-count 4
               :sort-mode :price-desc
               :collection {:raw 4}
               :selection {:input-count 4 :accepted-count 1}})]
    (is (str/includes? html "Показано 1 из 4"))
    (is (str/includes? html "<details><summary>Как отбирали</summary>"))
    (is (< (.indexOf html "<details><summary>Как отбирали</summary>")
           (.indexOf html "Собрано 4")))))

(deftest native-results-show-one-source-condition-and-source-attributes
  (let [html (r/render-results-rich
              [{:title "Телефон" :price 1000 :currency "KGS"
                :condition "used"
                :params {"memory" "128 GB"}
                :decision {:condition :unknown
                           :warnings ["Состояние в источнике не указано."]}}])]
    (is (= 1 (count (re-seq #"Б/у" html))))
    (is (empty? (re-seq #"⚠️" html)))
    (is (str/includes? html "<td>memory</td><td>128 GB</td>"))))

(deftest explicit-defect-stays-visible-despite-a-generic-source-condition
  (let [html (r/render-results-rich
              [{:title "Телефон" :price 1000 :currency "KGS"
                :condition "new"
                :url "https://lalafo.kg/ad/defect"
                :decision {:fit :direct :condition :damaged :warnings []}}])]
    (is (str/includes? html "повреждения или неисправности"))
    (is (str/includes? html "https://lalafo.kg/ad/defect"))))
