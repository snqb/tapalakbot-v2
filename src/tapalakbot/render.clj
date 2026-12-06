(ns tapalakbot.render
  "Deterministic card renderer for Telegram HTML.
   Multi-line blocks, bold titles, location chips, separators.
   LLM never touches this."
  (:require [clojure.string :as str]
            [clj-harness.telegram.format :as hfmt]
            [tapalakbot.rich-budget :as budget]
            [tapalakbot.rich-card :as rich-card]
            [tapalakbot.result-order :as result-order]))

;; ════════════════════ TIER ASSIGNMENT ════════════════════

(defn assign-tier
  "Assign :great/:good/:premium based on price vs market avg ratio.
   ratio < 0.7 → :great (fire deal)
   ratio > 1.3 → :premium
   else → :good"
  [price market-avg]
  (when (and price market-avg (pos? market-avg))
    (let [ratio (/ (double price) (double market-avg))]
      (cond
        (< ratio 0.7) :great
        (> ratio 1.3) :premium
        :else :good))))

(defn tier-emoji
  "Map tier keyword to emoji."
  [tier]
  (case tier
    :great   "🔥"
    :good    "💰"
    :premium "💎"
    "•"))

;; ════════════════════ PRICE FORMATTING ════════════════════

(defn format-price
  "Format source amounts without rounding away fractional units."
  [price]
  (when price
    (let [[whole fraction] (str/split (.toPlainString (bigdec price)) #"\." 2)
          grouped (-> whole str/reverse
                      (str/replace #"(\d{3})(?=\d)" "$1 ")
                      str/reverse)]
      (str grouped (when fraction (str "." fraction))))))

;; ════════════════════ HTML ESCAPING ════════════════════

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

(defn strip-markdown
  "Convert agent Markdown to Telegram-safe HTML through the shared harness
   formatter. Unsupported tables and ==highlights== are normalized before send."
  [text]
  (when text
    (-> text
        hfmt/md->html
        str/trim)))


;; ════════════════════ SINGLE CARD RENDERING ════════════════════

(defn render-card
  "Render a single card to Telegram HTML. Multi-line block format:
   🔥 <b>Title</b>
   💰 25 000 сом · 📍 Бишкек
   📋 Отличное состояние
   <i>Description snippet…</i>
   <a href=\"url\">Открыть на lalafo →</a>"
  [{:keys [title price currency url platform condition year mileage city tier desc]}]
  (let [emoji    (tier-emoji tier)
        price-s  (when price
                   (str "<b>" (format-money price currency) "</b>"))
        ;; Detail chips: location, year, mileage, condition
        chips    (cond-> []
                   city     (conj (str "📍 " (escape-html city)))
                   year     (conj (str year " г."))
                   mileage  (conj (str (format-price mileage) " км"))
                   condition (conj (str "📋 " (escape-html condition))))
        chip-str (when (seq chips) (str/join " · " chips))
        ;; Desc snippet (first 80 chars)
        desc-snip (when (and desc (pos? (count desc)))
                    (let [d (subs desc 0 (min 80 (count desc)))]
                      (str "<i>" (escape-html d)
                           (when (> (count desc) 80) "…") "</i>")))]
    (str emoji " <b>" (escape-html title) "</b>\n"
         (when price-s (str price-s "\n"))
         (when chip-str (str chip-str "\n"))
         (when desc-snip (str desc-snip "\n"))
         (when (and url (not (str/blank? url)))
           (str "<a href=\"" (escape-html url) "\">Открыть"
                (when platform (str " на " (escape-html (name platform))))
                " →</a>")))))

;; ════════════════════ GROUPED CARD RENDERING ════════════════════

(def tier-order [:great :good :premium])

(def tier-headers
  {:great   "🔥 Лучшая цена"
   :good    "💰 Хорошая цена"
   :premium "💎 Премиум"})

(defn render-cards
  "Group cards by tier and render with headers and separators.
   Cards without a tier go into :good by default."
  [cards]
  (let [grouped (->> cards
                     (map #(assoc % :tier (or (:tier %) :good)))
                     (group-by :tier))]
    (str/join "\n\n"
              (for [tier tier-order
                    :let [group (get grouped tier)]
                    :when (seq group)]
                (str "<b>" (tier-headers tier) "</b>\n\n"
                     (str/join "\n\n━━━━━━━━━━━━━━━\n\n"
                               (map render-card group)))))))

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

(defn- page-caption [n opts]
  (str "<p>Показано " n " из " (or (:pool-count opts) n)
       " · " (result-order/mode-label (:sort-mode opts)) "</p>"))

(defn- selection-details
  [opts]
  (when (or (:selection opts) (:collection opts))
    (str "<details><summary>Как отбирали</summary><p>"
         (escape-html
          (or (selection-summary-text opts)
              "Проверка завершена; подходящих вариантов не подтверждено."))
         "</p></details>")))

(defn- fit-transition [previous card]
  (let [fit #(some-> % :decision :fit name)
        before (fit previous) after (fit card)]
    (cond
      (and (= after "possible") (not= after before)) "<p><b>Соответствие нужно уточнить</b></p>"
      (and (= after "direct") (= before "possible")) "<p><b>Ближе к запросу</b></p>"
      :else "")))

(defn- compose-page [cards opts render?]
  (let [header (str (:prefix-html opts)
                    (if (seq cards) "<h2>Варианты</h2>"
                        "<h2>Подходящих вариантов не подтверждено</h2>"))
        footer (str (selection-details opts))
        room (budget/minus budget/limit (budget/cost (str header footer)))
        singleton-room (budget/minus room (budget/cost (page-caption 1 opts)))]
    (loop [pending (seq cards) page [] body (when render? (StringBuilder.)) left room]
      (let [n (inc (count page))
            card (first pending)
            fragment (when (and card (<= n 20))
                       (let [section (fit-transition (peek page) card)]
                         (str (when (> n 1) "<hr/>") section
                              (rich-card/html n card opts (format-money (:price card) (:currency card))
                                              (budget/minus singleton-room (budget/cost section))))))
            cost (when fragment (budget/cost fragment))]
        (if (and fragment (budget/fits? (budget/minus left (budget/cost (page-caption n opts))) cost))
          (do
            (when render? (.append ^StringBuilder body ^String fragment))
            (recur (next pending) (conj page card) body (budget/minus left cost)))
          (cond
            (and pending (or render? (empty? page)))
            (throw (ex-info "Result cards exceed Rich Message budget; select a page with result-page"
                            {:fitted (count page)}))
            (not render?) page
            (or (seq page) (:selection opts) (:collection opts))
            (str header (when (seq page) (page-caption (count page) opts)) body footer)))))))

(defn result-page
  "Original card prefix fitting a native document, including its actual header
   and disclosure. At most 20 cards / images, 32767 bytes, 499 opening tags.
   :prefix-html is trusted transport markup, included in both size and output."
  [cards opts]
  (compose-page cards opts false))

(defn render-results-rich
  "Render the entire supplied page. An oversized multi-card call fails rather
   than reporting a different set of cards as delivered. Use result-page first."
  ([cards] (render-results-rich cards {}))
  ([cards opts] (compose-page cards opts true)))

;; ════════════════════ FULL REPLY RENDERING ════════════════════

(defn render-reply
  "Render full Telegram HTML reply.
   Input: {:mode :intro :cards :cta :assumptions :market-note :comparison :verdict}
   Modes: :error, :no-results, :clarify, :shortlist, :research, :followup, :compare."
  [{:keys [mode intro cards cta assumptions market-note comparison verdict]}]
  (case mode
    :error      (str "❌ " (or intro "Произошла ошибка. Попробуйте ещё раз."))
    :no-results (str "🔍 " (or intro "Ничего не найдено по вашему запросу.")
                     (when (seq assumptions)
                       (str "\n\nПредположения: " (if (vector? assumptions) (str/join " · " assumptions) assumptions))))
    :clarify    (str "❗ " (or intro "Уточните, пожалуйста, ваш запрос."))
    ;; Research mode — intro + market note + cards
    :research
    (str (when (and intro (not (str/blank? intro)))
           (str (strip-markdown intro) "\n\n"))
         (when (and market-note (not (str/blank? market-note)))
           (str "<i>" (escape-html market-note) "</i>\n\n"))
         (when (seq cards)
           (render-cards cards))
         (when (seq assumptions)
           (let [a (if (vector? assumptions) (str/join " · " assumptions) (str assumptions))]
             (str "\n\n<i>" a "</i>")))
         (when (and cta (not (str/blank? cta)))
           (str "\n\n💬 " cta)))
    ;; Followup mode — conversational answer, no cards
    :followup
    (str (when (and intro (not (str/blank? intro)))
           (strip-markdown intro))
         (when (and cta (not (str/blank? cta)))
           (str "\n\n💬 " cta)))
    ;; Compare mode — intro + comparison points + verdict
    :compare
    (str (when (and intro (not (str/blank? intro)))
           (str (strip-markdown intro) "\n\n"))
         (when (seq comparison)
           (str (str/join "\n" (map #(str "• " (escape-html %)) comparison)) "\n\n"))
         (when (and verdict (not (str/blank? verdict)))
           (str "<b>Итог:</b> " (escape-html verdict) "\n"))
         (when (and cta (not (str/blank? cta)))
           (str "\n💬 " cta)))
    ;; Default: full card render (shortlist, refine, etc.)
    (str (when (and intro (not (str/blank? intro)))
           (str (strip-markdown intro) "\n\n"))
         (when (seq cards)
           (render-cards cards))
         (when (seq assumptions)
           (let [a (if (vector? assumptions) (str/join " · " assumptions) (str assumptions))]
             (str "\n\n<i>" a "</i>")))
         (when (and cta (not (str/blank? cta)))
           (str "\n\n💬 " cta)))))

(defn render-welcome
  "Render welcome/greeting message."
  [name]
  (str "👋 Салам, " (escape-html (or name "друг")) "!\n\n"
       "Я <b>TapalakBot</b> — умный помощник по покупкам на Lalafo.kg 🇰🇬\n\n"
       "Просто напиши что ищешь! 🔍"))
