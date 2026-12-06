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

(defn format-money
  "Render a source amount and currency; unknown currency never becomes KGS."
  [price currency]
  (if (some? price)
    (str (format-price price) " "
         (cond (str/blank? currency) "валюта не указана"
               (= "KGS" (str/upper-case currency)) "сом"
               :else (escape-html currency)))
    "Цена не указана"))

(defn- source-link [url label]
  (when (and (string? url) (re-matches #"https?://[^\s/]+(?:/[^\s]*)?" url))
    (str "<a href=\"" (escape-html url) "\">" label "</a>")))

(defn- title-html [{:keys [title]}]
  (escape-html (if (str/blank? title) "Объявление" title)))

(defn render-card
  "Compact single listing for the legacy text fallback; the caller supplies its number."
  [{:keys [price currency url] :as card}]
  (str (title-html card) " — <b>" (format-money price currency) "</b>"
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

(defn- listing-row [offset {:keys [result-index url price currency] :as card}]
  (let [number (escape-html (or result-index (inc offset)))
        note (advice/nuance card)]
    {:number number
     :row (str "<tr><td><b>" number ".</b> " (title-html card)
               (when note (str "<br/><i>" (escape-html note) "</i>"))
               "</td><td align=\"right\" valign=\"top\">" (format-money price currency) "</td></tr>")
     :link (source-link url (str "№" number))}))

(defn- page-body [rows {:keys [pool-count sort-mode]}]
  (if (seq rows)
    (let [start (:number (first rows))
          end (:number (peek rows))
          links (keep :link rows)]
      (str "<table striped><caption>" start (when (not= start end) (str "–" end))
           (when pool-count (str " из " (escape-html pool-count)))
           (when sort-mode (str " · " (result-order/mode-label sort-mode)))
           "</caption><tr><th>Товар</th><th align=\"right\">Цена</th></tr>"
           (apply str (map :row rows)) "</table>"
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
