(ns tapalakbot.render
  "Deterministic Telegram comparison pages over the original, ordered listings."
  (:require [clojure.string :as str]
            [tapalakbot.render-advice :as advice]
            [tapalakbot.rich-budget :as budget]
            [tapalakbot.result-order :as result-order]))

(def page-size 5)

(defn format-price
  "Format source amounts without rounding away fractional units."
  [price]
  (when price
    (let [[whole fraction] (str/split (.toPlainString (bigdec price)) #"\." 2)
          grouped (-> whole str/reverse
                      (str/replace #"(\d{3})(?=\d)" "$1 ")
                      str/reverse)]
      (str grouped (when fraction (str "." fraction))))))

(defn escape-html
  "Escape HTML special chars for Telegram."
  [s]
  (-> (str s)
      (str/replace "&" "&amp;")
      (str/replace "<" "&lt;")
      (str/replace ">" "&gt;")
      (str/replace "\"" "&quot;")))

(defn- currency-html [currency]
  (when-not (str/blank? currency)
    (if (= "KGS" (str/upper-case currency)) "сом" (escape-html currency))))

(defn- amount-with-unit [amount unit]
  (if amount (str amount " " (or unit "валюта не указана")) "Цена не указана"))

(defn format-money
  "Render a source amount and currency; unknown currency never becomes KGS."
  [price currency]
  (amount-with-unit (format-price price) (when (some? price) (currency-html currency))))

(defn- source-link [url label]
  (when (and (string? url) (re-matches #"https?://[^\s/]+(?:/[^\s]*)?" url))
    (str "<a href=\"" (escape-html url) "\">" label "</a>")))

(defn- display-title [title]
  (if (str/blank? title) "Объявление" title))

(defn render-card
  "Compact single listing for the legacy text fallback; the caller supplies its number."
  [{:keys [price currency url] :as card}]
  (str (escape-html (display-title (:title card))) " — <b>" (format-money price currency) "</b>"
       (when-let [note (advice/nuance card)] (str " · " (escape-html note)))
       (when-let [link (source-link url "Открыть")] (str " · " link))))

(defn selection-summary-text
  "Describe only source counts and completed selection decisions."
  [{:keys [selection collection]}]
  (let [parts (cond-> []
                (number? (:raw collection))
                (conj (str "Собрано " (:raw collection)))
                (number? (:input-count selection))
                (conj (str "проверено " (:input-count selection)))
                (number? (:accepted-count selection))
                (conj (str (:accepted-count selection) " ближе к запросу"))
                (number? (:rejected-count selection))
                (conj (str (:rejected-count selection) " отклонено"))
                (pos? (or (:uncertain-count selection) 0))
                (conj (str (:uncertain-count selection) " требуют проверки"))
                (:truncated collection)
                (conj "сбор ограничен")
                (pos? (or (:failed-queries collection) 0))
                (conj "часть запросов к площадке не выполнена"))]
    (when (seq parts) (str (str/join " · " parts) "."))))

(defn- selection-details [opts]
  (when-let [summary (selection-summary-text opts)]
    (str "<details><summary>Как отбирали</summary><p>" (escape-html summary) "</p></details>")))

(defn- quantity-field? [s]
  ;; A whole catalogue value, e.g. «128 ГБ» or «память 64 ГБ».
  (re-matches #"(?:\p{L}+ )?\d+(?:[.,]\d+)? ?[\p{L}%\"]+" s))

(defn- compact-field? [s]
  (or (quantity-field? s)
      (re-matches #"\p{Lu}[\p{L}\d/-]*(?: \d[\p{L}\d-]*)?" s)))

(defn- shared-subject [titles]
  ;; Commas alone are not proof of an attribute list. Only lift whole compact
  ;; fields at a quantity boundary, never a clause such as «но не включается».
  ;; Duplicate listings can have the same suffix, but there must be a real
  ;; comparison. No case folding, punctuation cleanup or suffix reassembly.
  (when (and (next titles) (not (apply = titles)))
    (let [fields (mapv #(str/split % #", " -1) titles)
          common (->> (apply map vector fields)
                      (take-while #(apply = %))
                      (mapv first))
          n (count common)]
      (when (and (pos? n) (every? #(< n (count %)) fields)
                 (every? compact-field? common))
        (let [variants (map #(nth % n) fields)]
          (when (and (every? compact-field? variants)
                     (or (quantity-field? (peek common))
                         (every? quantity-field? variants))
                     ;; A single prose verb followed by differing durations
                     ;; is not a model. A lone subject needs an identifier.
                     (or (> n 1) (re-find #"\p{L}.*\d" (first common))))
            (str/join ", " common)))))))

(defn- listing-row [offset {:keys [result-index url title price currency] :as card}]
  (let [number (escape-html (or result-index (inc offset)))]
    {:number number :title (display-title title)
     :note (when-let [note (advice/nuance card)] (str " · <i>" (escape-html note) "</i>"))
     :amount (format-price price)
     :unit (when (some? price) (currency-html currency))
     :link (source-link url (str "№" number))}))

(defn- row-html [cut shared-unit {:keys [number title note amount unit]}]
  (str "<tr><td><b>" number ".</b> " (escape-html (if cut (subs title cut) title))
       note "</td><td align=\"right\" valign=\"top\">"
       (if shared-unit (str/replace amount \space \u202f) (amount-with-unit amount unit))
       "</td></tr>"))

(defn- page-body [rows {:keys [pool-count sort-mode]}]
  (if (seq rows)
    (let [subject (shared-subject (map :title rows))
          cut (when subject (+ 2 (count subject)))
          unit (:unit (first rows))
          shared-unit (when (and unit (every? #(= unit (:unit %)) (next rows))) unit)
          start (:number (first rows))
          end (:number (peek rows))
          links (keep :link rows)]
      (str "<table striped>" (when subject (str "<caption>" (escape-html subject) "</caption>"))
           "<tr><th align=\"left\">" start (when (not= start end) (str "–" end))
           (when pool-count (str " из " (escape-html pool-count)))
           (when sort-mode (str " · " (result-order/mode-label sort-mode)))
           "</th><th align=\"right\">" (or shared-unit "Цена") "</th></tr>"
           (apply str (map #(row-html cut shared-unit %) rows)) "</table>"
           (when (seq links) (str "<p>Открыть: " (str/join " · " links) "</p>"))))
    "<p>Подходящих вариантов не подтверждено.</p>"))

(defn- compose-page [cards opts render?]
  (when (and render? (> (bounded-count (inc page-size) cards) page-size))
    (throw (ex-info "Too many listings for one page" {:page-size page-size})))
  (let [page (if (vector? cards) (subvec cards 0 (min page-size (count cards)))
                 (into [] (take page-size) cards))
        rows (vec (map-indexed listing-row page))
        prefix (:prefix-html opts)
        footer (selection-details opts)
        room (budget/minus budget/limit (budget/cost (str prefix footer)))]
    (loop [n (count page)]
      (let [body (page-body (subvec rows 0 n) opts)]
        (cond
          (budget/fits? room (budget/cost body))
          (if render? (str prefix body footer) (subvec page 0 n))

          ;; Never shorten a price, a qualified claim or a URL to make it fit.
          (or render? (<= n 1))
          (throw (ex-info "Listings exceed Rich Message budget" {:count n}))

          :else (recur (dec n)))))))

(defn result-page
  "Longest original prefix fitting a five-row document, with these exact options.
   Throws if even the first original listing cannot be delivered intact."
  [cards opts]
  (compose-page cards opts false))

(defn render-results-rich
  "Render exactly the supplied page or fail. Trusted :prefix-html counts toward the budget."
  ([cards] (render-results-rich cards {}))
  ([cards opts] (compose-page cards opts true)))

(defn render-welcome
  "Render welcome/greeting message."
  [name]
  (str "👋 Салам, " (escape-html (or name "друг")) "!\n\n"
       "Я <b>TapalakBot</b> — умный помощник по покупкам на Lalafo.kg 🇰🇬\n\n"
       "Просто напиши что ищешь! 🔍"))
