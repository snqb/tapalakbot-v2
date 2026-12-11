(ns tapalakbot.render
  "Deterministic Telegram comparison pages over the original, ordered listings."
  (:require [clojure.string :as str]
            [tapalakbot.listing-facts :as facts]
            [tapalakbot.render-advice :as advice]
            [tapalakbot.render-table-brief :as brief]
            [tapalakbot.render-table-title :as titles]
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
                (pos? (or (:fx-unavailable-skipped collection) 0))
                (conj (str "без курса не проверено: " (:fx-unavailable-skipped collection)))
                (:truncated collection)
                (conj "сбор ограничен")
                (pos? (or (:failed-queries collection) 0))
                (conj "часть запросов к площадке не выполнена"))]
    (when (seq parts) (str (str/join " · " parts) "."))))

(defn- selection-details [opts]
  (when-let [summary (selection-summary-text opts)]
    (str "<details><summary>Как отбирали</summary><p>" (escape-html summary) "</p></details>")))

(defn- listing-row [comparison-fields number {:keys [result-index url title price currency] :as card}]
  (let [brief (brief/project card comparison-fields)]
    (merge brief (titles/project card (display-title title) (:slots brief))
           {:number (or result-index number) :href (source-href url)
            :amount (format-price price) :unit (when (some? price) (currency-html currency))})))

(defn- table-price [amount unit shared-unit]
  ;; Bind ordinary thousands groups, not the currency: 490 000 / сом.
  ;; Don't force an arbitrarily wide mixed-currency amount onto a phone.
  (let [digits (when amount
                 (if (or shared-unit (<= (count amount) 9))
                   (str/replace amount \space \u202f)
                   amount))]
    (if shared-unit digits (amount-with-unit digits unit))))

(defn- row-html [layout {:keys [number amount unit href] :as row}]
  (let [note (brief/text row layout)]
    (str "<tr><td valign=\"top\"><b>" (escape-html number) ".</b>"
         (when (and (= :marked (:condition-key layout)) (get-in row [:guidance :unknown])) "*")
         " " (linked-title (titles/label row (:titles layout)) href)
         (if (:heading layout)
           (str "</td><td valign=\"top\">" (escape-html note))
           (when note (str "<br/>" (escape-html note))))
         "</td><td align=\"right\" valign=\"top\">"
         (table-price amount unit (:unit layout))
         "</td></tr>")))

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

(defn- table-caption [n titles common-fields shared-unknown?]
  (let [fields (map (fn [{:keys [label value]}] (str label " " (brief/display-value value))) common-fields)
        items (if shared-unknown? (cons "состояние не указано" fields) fields)
        caption (:caption titles)]
    (if (seq items)
      (str caption (when caption " · ")
           ;; A shared catalogue title can already end with «У всех: Седан».
           (when-not (seq (:shared titles)) (if (= 2 n) "У обоих: " "У всех: "))
           (str/join " · " items))
      caption)))

(defn- table-document [rows opts {:keys [shared-fit? condition-key holes? common-fields heading titles unit]} body]
  (let [shared-unknown? (and (= :all condition-key) (or (seq common-fields) (seq (:shared titles))))]
    (str "<p>" (result-header (:number (first rows)) (:number (peek rows)) opts)
         (when shared-fit? " · Могут не подойти")
         (case condition-key
           :all (when-not shared-unknown? " · У всех: состояние не указано")
           :marked " · * Состояние не указано"
           nil)
         (when holes? " · — нет данных") "</p>"
         "<table striped>"
         (when-let [s (table-caption (count rows) titles common-fields shared-unknown?)]
           (str "<caption>" (escape-html s) "</caption>"))
         "<tr><th align=\"left\">Вариант</th>"
         (when heading (str "<th align=\"left\">" (escape-html heading) "</th>"))
         "<th align=\"right\">" (or unit "Цена") "</th></tr>" body "</table>")))

(defn- layout-by-count [rows group]
  (let [brief-at (brief/layout-by-count rows group)
        unit (:unit (first rows))
        uniform (when unit (count (take-while #(= unit (:unit %)) rows)))]
    (fn [n]
      (assoc (brief-at n)
             :unit (when (and uniform (<= n uniform)) unit)
             :titles (titles/layout (subvec rows 0 n))))))

(defn- page-body [rows opts layout]
  (if (seq rows)
    (table-document rows opts layout (str/join (map #(row-html layout %) rows)))
    "<p>Подходящих вариантов не подтверждено.</p>"))

(defn- out-of-room! [n]
  (throw (ex-info "Listings exceed Rich Message budget" {:count n})))

(defn- room-by-count [room rows layout]
  (vec (reductions budget/minus room
                   (map #(budget/cost (row-html layout %)) rows))))

(defn- fitting-page [rows opts room]
  ;; Page styles need not be monotonic in size. Test largest first and reuse
  ;; cumulative row costs as long as the labels, values and warnings agree.
  (let [layout-at (layout-by-count rows (:result-group opts))]
    (loop [n (count rows) previous nil costs nil]
      (when (zero? n) (out-of-room! 1))
      (let [page (subvec rows 0 n)
            layout (layout-at n)
            shape (dissoc layout :holes? :heading)
            costs (if (= previous shape) costs (room-by-count room page layout))
            remaining (nth costs n)]
        (if (budget/fits? remaining (budget/cost (table-document page opts layout "")))
          [n layout]
          (recur (dec n) shape costs))))))

(defn- possible-rows [cards start room comparison-fields]
  ;; The last ordinary comma-field survives prefix lifting. A template's
  ;; last atom can move into the caption or the brief, so only bound its link.
  (loop [rows [] room room]
    (let [i (count rows)]
      (if (= i (count cards))
        rows
        (let [row (listing-row comparison-fields (+ start i) (nth cards i))
              [bytes tags] (budget/cost (linked-title (or (peek (:fields row)) "") (:href row)))
              ;; A later prefix may lift every planned value: tr, two td
              ;; and the bold number still survive, even then.
              row-tags (if (seq comparison-fields) 4 5)
              remaining (budget/minus room [bytes (+ tags row-tags)])]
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
        [n layout] (if (seq rows) (fitting-page rows opts room) [0 nil])]
    {:cards (subvec cards 0 n)
     :content (checked-document (subvec rows 0 n) opts details layout)}))

(defn render-results-rich
  "Render exactly the supplied cards or fail. Trusted :prefix-html counts toward the budget."
  ([cards] (render-results-rich cards {}))
  ([cards opts]
   (let [start (or (:group-start opts) 1)
         fields (facts/comparison-fields (:compare-by opts))
         rows (into [] (map-indexed #(listing-row fields (+ start %1) %2)) cards)
         layout ((layout-by-count rows (:result-group opts)) (count rows))]
     (checked-document rows opts (selection-details opts) layout))))

(defn render-welcome
  "Render welcome/greeting message."
  [name]
  (str "👋 Салам, " (escape-html (or name "друг")) "!\n\n"
       "Я <b>TapalakBot</b> — умный помощник по покупкам на Lalafo.kg 🇰🇬\n\n"
       "Просто напиши что ищешь! 🔍"))
