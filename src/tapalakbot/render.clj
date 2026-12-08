(ns tapalakbot.render
  "Deterministic Telegram comparison pages over the original, ordered listings."
  (:require [clojure.string :as str]
            [tapalakbot.render-advice :as advice]
            [tapalakbot.rich-budget :as budget]
            [tapalakbot.result-order :as result-order]))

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

(defn- shared-subject [rows]
  ;; Commas alone are not proof of an attribute list. Only lift whole compact
  ;; fields at a quantity boundary, never a clause such as «но не включается».
  ;; Duplicate listings can have the same suffix, but there must be a real
  ;; comparison. No case folding, punctuation cleanup or suffix reassembly.
  (when (and (next rows) (not (apply = (map :title rows))))
    (let [fields (map :fields rows)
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
  (let [number (escape-html (or result-index (inc offset)))
        title (display-title title)]
    {:number number :title title :fields (str/split title #", " -1)
     :note (escape-html (or (advice/nuance card) "—"))
     :amount (format-price price)
     :unit (when (some? price) (currency-html currency))
     :link (source-link url (str "№" number))}))

(defn- row-html [cut shared-unit {:keys [number title note amount unit]}]
  (str "<tr><td valign=\"top\"><b>" number ".</b> " (escape-html (if cut (subs title cut) title))
       "</td><td valign=\"top\">" note "</td><td align=\"right\" valign=\"top\">"
       (if shared-unit (str/replace amount \space \u202f) (amount-with-unit amount unit))
       "</td></tr>"))

(def ^:private link-separator " · ")

(defn- table-document [rows {:keys [pool-count sort-mode]} subject unit body links]
  (let [start (:number (first rows))
        end (:number (peek rows))]
    (str "<p>" start (when (not= start end) (str "–" end))
         (when pool-count (str " из " (escape-html pool-count)))
         (when sort-mode (str " · " (result-order/mode-label sort-mode))) "</p>"
         "<table striped>" (when subject (str "<caption>" (escape-html subject) "</caption>"))
         "<tr><th align=\"left\">Вариант</th><th align=\"left\">Кратко</th><th align=\"right\">"
         (or unit "Цена") "</th></tr>" body "</table>"
         (when links (str "<p>Открыть: " links "</p>")))))

(defn- common-unit [rows]
  (let [unit (:unit (first rows))]
    (when (and unit (every? #(= unit (:unit %)) (next rows))) unit)))

(defn- page-body [rows opts]
  (if (seq rows)
    (let [subject (shared-subject rows)
          cut (when subject (+ 2 (count subject)))
          unit (common-unit rows)
          links (seq (keep :link rows))]
      (table-document rows opts subject unit
                      (str/join (map #(row-html cut unit %) rows))
                      (when links (str/join link-separator links))))
    "<p>Подходящих вариантов не подтверждено.</p>"))

(defn- out-of-room! [n]
  (throw (ex-info "Listings exceed Rich Message budget" {:count n})))

(defn- room-by-count [room rows unit]
  ;; Charge each unshortened row and escaped href once per price representation.
  (vec (reductions budget/minus room
                   (map #(budget/cost (str (row-html nil unit %) (:link %))) rows))))

(defn- fitting-count [rows opts room]
  ;; An additional title can *introduce* a shared caption and shrink the body.
  ;; Binary search on rendered size would therefore lose valid listings. Keep
  ;; cumulative row costs; scan only the small contextual frame per prefix.
  (let [unit (:unit (first rows))
        uniform (if unit (count (take-while #(= unit (:unit %)) rows)) 0)
        factored (delay (room-by-count room (subvec rows 0 uniform) unit))
        mixed (delay (room-by-count room rows nil))
        link-counts (vec (reductions + 0 (map #(if (:link %) 1 0) rows)))]
    (loop [n (count rows)]
      (when (zero? n) (out-of-room! 1))
      (let [unit (when (<= n uniform) unit)
            [bytes tags] (nth (if unit @factored @mixed) n)]
        (if (neg? tags)
          (recur (dec n))
          (let [page (subvec rows 0 n)
                subject (shared-subject page)
                saved (if subject (* n (first (budget/cost (str (escape-html subject) ", ")))) 0)
                links (nth link-counts n)
                frame (table-document page opts subject unit ""
                                      (when (pos? links) (str/join link-separator (repeat links ""))))]
            (if (budget/fits? [(+ bytes saved) tags] (budget/cost frame))
              n
              (recur (dec n)))))))))

(defn- possible-rows [cards room]
  ;; Even a future caption cannot remove a row's last title field, note or
  ;; link. Stop before constructing projections for hundreds of later cards
  ;; when (for example) the first two escaped URLs already fill the document.
  (loop [rows [] room room]
    (let [i (count rows)]
      (if (= i (count cards))
        rows
        (let [row (listing-row i (nth cards i))
              minimum (str (escape-html (peek (:fields row))) (:note row) (:link row))
              remaining (budget/minus room (budget/cost minimum))]
          (if (every? #(not (neg? %)) remaining)
            (recur (conj rows row) remaining)
            (if (zero? i) (out-of-room! 1) rows)))))))

(defn result-page
  "Longest original prefix fitting one physical Rich document with these options.
   Throws if even the first original listing cannot be delivered intact."
  [cards opts]
  (let [cards (vec cards)
        room (budget/minus budget/limit (budget/cost (str (:prefix-html opts) (selection-details opts))))
        rows (possible-rows cards room)]
    (if (empty? rows)
      (if (budget/fits? room (budget/cost (page-body rows opts))) cards (out-of-room! 0))
      (subvec cards 0 (fitting-count rows opts room)))))

(defn render-results-rich
  "Render exactly the supplied cards or fail. Trusted :prefix-html counts toward the budget."
  ([cards] (render-results-rich cards {}))
  ([cards opts]
   (let [rows (into [] (map-indexed listing-row) cards)
         html (str (:prefix-html opts) (page-body rows opts) (selection-details opts))]
     (if (budget/fits? budget/limit (budget/cost html)) html (out-of-room! (count rows))))))

(defn render-welcome
  "Render welcome/greeting message."
  [name]
  (str "👋 Салам, " (escape-html (or name "друг")) "!\n\n"
       "Я <b>TapalakBot</b> — умный помощник по покупкам на Lalafo.kg 🇰🇬\n\n"
       "Просто напиши что ищешь! 🔍"))
