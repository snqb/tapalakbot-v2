(ns tapalakbot.render
  "Deterministic Telegram comparison pages over the original, ordered listings."
  (:require [clojure.string :as str]
            [tapalakbot.listing-facts :as facts]
            [tapalakbot.render-advice :as advice]
            [tapalakbot.render-table-brief :as brief]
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

(defn- source-href [url]
  (when (and (string? url) (re-matches #"https?://[^\s/]+(?:/[^\s]*)?" url))
    (escape-html url)))

(defn- linked-title [title href]
  (let [label (escape-html title)]
    (if href (str "<a href=\"" href "\">" label "</a>") label)))

(defn- display-title [title]
  (if (str/blank? title) "Объявление" title))

(defn render-card
  "One legacy listing, optionally with normalized comparison field names."
  ([card] (render-card card []))
  ([{:keys [price currency url] :as card} comparison-fields]
   (str (linked-title (display-title (:title card)) (source-href url))
        " — <b>" (format-money price currency) "</b>"
        (when-let [note (advice/nuance card comparison-fields)]
          (str " · " (escape-html note))))))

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

(defn- listing-row [comparison-fields number {:keys [result-index url title price currency] :as card}]
  (let [title (display-title title)]
    (assoc (brief/project card comparison-fields)
           :number (or result-index number) :title title :fields (str/split title #", " -1)
           :amount (format-price price) :unit (when (some? price) (currency-html currency))
           :href (source-href url))))

(defn- row-html [cut shared-unit layout {:keys [number title amount unit href] :as row}]
  (str "<tr><td valign=\"top\"><b>" (escape-html number) ".</b>"
       (when (and (= :marked (:condition-key layout)) (get-in row [:guidance :unknown])) "*")
       " " (linked-title (if cut (subs title cut) title) href)
       "</td><td valign=\"top\">" (escape-html (brief/text row layout))
       "</td><td align=\"right\" valign=\"top\">"
       (if shared-unit (str/replace amount \space \u202f) (amount-with-unit amount unit))
       "</td></tr>"))

(defn result-header
  "Inline HTML shared by Rich and legacy pages. Ranges are global listing numbers;
   a labeled group's count is its own size, not the last number in the group."
  [start end {:keys [result-group pool-count group-start sort-mode] :or {group-start 1}}]
  (let [label (case result-group :direct "Подходят под запрос" :possible "С оговорками" nil)
        span (str (escape-html start) (when (not= start end) (str "–" (escape-html end))))]
    (str (if label
           (str "<b>" label (when pool-count (str ": " (escape-html pool-count))) "</b>"
                (when-not (and pool-count (= start group-start) (= end (+ group-start pool-count -1)))
                  (str " · № " span)))
           (str span (when pool-count (str " из " (escape-html pool-count)))))
         (when sort-mode (str " · " (result-order/mode-label sort-mode))))))

(defn- table-document [rows opts subject unit {:keys [shared-fit? condition-key holes? heading]} body]
  (str "<p>" (result-header (:number (first rows)) (:number (peek rows)) opts)
       (when shared-fit? " · Могут не подойти")
       (case condition-key :all " · У всех: состояние не указано" :marked " · * Состояние не указано" nil)
       (when holes? " · Прочерк — нет данных в параметрах") "</p>"
       "<table striped>" (when subject (str "<caption>" (escape-html subject) "</caption>"))
       "<tr><th align=\"left\">Вариант</th><th align=\"left\">" (escape-html heading)
       "</th><th align=\"right\">"
       (or unit "Цена") "</th></tr>" body "</table>"))

(defn- common-unit [rows]
  (let [unit (:unit (first rows))]
    (when (and unit (every? #(= unit (:unit %)) (next rows))) unit)))

(defn- page-body [rows opts layout]
  (if (seq rows)
    (let [subject (shared-subject rows)
          cut (when subject (+ 2 (count subject)))
          unit (common-unit rows)]
      (table-document rows opts subject unit layout (str/join (map #(row-html cut unit layout %) rows))))
    "<p>Подходящих вариантов не подтверждено.</p>"))

(defn- out-of-room! [n]
  (throw (ex-info "Listings exceed Rich Message budget" {:count n})))

(defn- room-by-count [room rows unit layout]
  (vec (reductions budget/minus room
                   (map #(budget/cost (row-html nil unit layout %)) rows))))

(defn- fitting-count [rows opts room layout-at]
  ;; A longer prefix can fit when it introduces a title caption or shares a
  ;; warning. Test largest first. Reprice rows only when their representation
  ;; changes (currency, first evidence for ≤4 fields, or a page warning key).
  (let [first-unit (:unit (first rows))
        uniform (if first-unit (count (take-while #(= first-unit (:unit %)) rows)) 0)]
    (loop [n (count rows) previous nil costs nil]
      (when (zero? n) (out-of-room! 1))
      (let [page (subvec rows 0 n)
            layout (layout-at n)
            unit (when (<= n uniform) first-unit)
            shape [unit (:indices layout) (:shared-fit? layout) (:condition-key layout)]
            costs (if (= previous shape) costs (room-by-count room page unit layout))
            [bytes tags] (nth costs n)]
        (if (neg? tags)
          (recur (dec n) shape costs)
          (let [subject (shared-subject page)
                saved (if subject (* n (first (budget/cost (str (escape-html subject) ", ")))) 0)
                frame (table-document page opts subject unit layout "")]
            (if (budget/fits? [(+ bytes saved) tags] (budget/cost frame))
              n
              (recur (dec n) shape costs))))))))

(defn- possible-rows [cards start room comparison-fields]
  ;; A later row can change the shared brief key, title caption and currency,
  ;; but cannot remove any row's last title field, link or basic table tags.
  (loop [rows [] room room]
    (let [i (count rows)]
      (if (= i (count cards))
        rows
        (let [row (listing-row comparison-fields (+ start i) (nth cards i))
              [bytes tags] (budget/cost (linked-title (peek (:fields row)) (:href row)))
              ;; Every row also has tr, three td and a bold number, even
              ;; when its whole title prefix and price unit are shared.
              remaining (budget/minus room [bytes (+ tags 5)])]
          (if (every? #(not (neg? %)) remaining)
            (recur (conj rows row) remaining)
            (if (zero? i) (out-of-room! 1) rows)))))))

(defn- checked-document [rows opts details layout]
  (let [html (str (:prefix-html opts) (page-body rows opts layout) details)]
    (if (budget/fits? budget/limit (budget/cost html)) html (out-of-room! (count rows)))))

(defn result-page
  "Return {:cards original-prefix :content html} for the largest fitting page.
   Throws if even the first listing cannot be delivered intact."
  [cards opts]
  (let [cards (vec cards)
        details (selection-details opts)
        room (budget/minus budget/limit (budget/cost (str (:prefix-html opts) details)))
        rows (possible-rows cards (or (:group-start opts) 1) room (facts/comparison-fields (:compare-by opts)))
        layout-at (brief/layout-by-count rows (:result-group opts))
        n (if (seq rows) (fitting-count rows opts room layout-at) 0)]
    {:cards (subvec cards 0 n)
     :content (checked-document (subvec rows 0 n) opts details (layout-at n))}))

(defn render-results-rich
  "Render exactly the supplied cards or fail. Trusted :prefix-html counts toward the budget."
  ([cards] (render-results-rich cards {}))
  ([cards opts]
   (let [start (or (:group-start opts) 1)
         fields (facts/comparison-fields (:compare-by opts))
         rows (into [] (map-indexed #(listing-row fields (+ start %1) %2)) cards)
         layout ((brief/layout-by-count rows (:result-group opts)) (count rows))]
     (checked-document rows opts (selection-details opts) layout))))

(defn render-welcome
  "Render welcome/greeting message."
  [name]
  (str "👋 Салам, " (escape-html (or name "друг")) "!\n\n"
       "Я <b>TapalakBot</b> — умный помощник по покупкам на Lalafo.kg 🇰🇬\n\n"
       "Просто напиши что ищешь! 🔍"))
