(ns tapalakbot.rich-card
  "One native marketplace card. The HTML grammar has a fixed depth: no source
   string can introduce a block, link, or attachment."
  (:require [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [tapalakbot.listing-facts :as facts]
            [tapalakbot.render-advice :as advice]
            [tapalakbot.rich-budget :as budget]))

(defn- http-url [s]
  (when (and (string? s) (re-matches #"https?://[^\s/]+(?:/[^\s]*)?" s)) s))

(defn- condition-label [value]
  (get {"used" "Б/у" "new" "Новое" "damaged" "Повреждено"
        "refurbished" "Восстановлено" "unknown" "Не указано"}
       (str/lower-case value) value))

(defn- row-html [[label value] compact?]
  (let [value (if (= "состояние" (str/lower-case label)) (condition-label value) value)]
    (str "<tr><td>" (tg/escape-html (if compact? (advice/excerpt label 80) label))
         "</td><td>" (tg/escape-html (if compact? (advice/excerpt value 180) value))
         "</td></tr>")))

(defn- table [rows compact? caption?]
  (str "<table>" (when caption? "<caption>По объявлению</caption>")
       (apply str (map #(row-html % compact?) rows)) "</table>"))

(defn- ceil-div [n divisor] (quot (+ n divisor -1) divisor))

(defn- preview-count [rows n]
  ;; Rough two-column line lengths at phone width. Three long prose values
  ;; can take more room than five short specs. Always show the first row.
  (loop [i 0 lines 0]
    (if (= i (if (> n 5) 3 n))
      i
      (let [[label value] (nth rows i)
            total (+ lines (max 1 (ceil-div (count label) 14) (ceil-div (count value) 21)))]
        (if (and (pos? i) (> total 7)) i (recur (inc i) total))))))

(defn- tables [rows n compact?]
  (when (pos? n)
    (let [preview (preview-count rows n)]
      (str (table (subvec rows 0 preview) compact? true)
           (when (< preview n)
             (str "<details><summary>Ещё характеристики (" (- n preview) ")</summary>"
                  (table (subvec rows preview n) compact? false) "</details>"))))))

(defn- fitted-tables [rows room]
  ;; Even without other content, 167 rows × 3 opening tags cannot fit. For
  ;; ordinary listings no row or value is truncated, even behind a disclosure.
  (let [n (count rows)
        full (when (< n 167) (or (tables rows n false) ""))]
    (if (and full (budget/fits? room (budget/cost full)))
      full
      (let [notice "<p><i>Характеристики показаны не полностью.</i></p>"
            room (budget/minus room (budget/cost notice))]
        (loop [lo 0 hi (min n 166) best ""]
          (if (> lo hi)
            (str best notice)
            (let [mid (quot (+ lo hi) 2)
                  html (or (tables rows mid true) "")]
              (if (budget/fits? room (budget/cost html))
                (recur (inc mid) hi html)
                (recur lo (dec mid) best)))))))))

(defn- maybe-fits [room html]
  (when (budget/fits? room (budget/cost html)) html))

(defn html
  "Render within the room available to a *singleton*. Never shrink richer
   listings just to squeeze them onto the tail of another page."
  [index {:keys [title url image images city platform] :as card} opts price room]
  (let [rows (facts/characteristics card)
        city (if (map? city) (or (:name city) (get city "name")) city)
        heading (str "<h3>" (or (:result-index card) index) ". "
                     (tg/escape-html (advice/excerpt (if (str/blank? title) "Объявление" title) 150)) "</h3>")
        caption (str "<p><b>" (or (maybe-fits [6000 2] price) "Цена не помещается в сообщение") "</b>"
                     (when-not (str/blank? (str city))
                       (str " · " (tg/escape-html (advice/excerpt city 70))))
                     "</p>")
        intro (str heading caption)
        room (budget/minus room (budget/cost intro))
        link (when (http-url url)
               (str "<p><a href=\"" (tg/escape-html url) "\">"
                    (if (= :lalafo platform) "Открыть на Lalafo.kg" "Открыть объявление") " →</a></p>"))
        ;; Keep targets whole. A URL longer than Telegram's entire payload
        ;; cannot be presented as a valid action by truncating its target.
        link (or (maybe-fits (budget/minus room [512 10]) (str link))
                 "<p>Ссылка слишком длинная для сообщения.</p>")
        room (budget/minus room (budget/cost link))
        media (when (not= false (:include-images? opts))
                (when-let [src (some http-url (cons image images))]
                  (str "<img src=\"" (tg/escape-html src) "\"/>")))
        media (or (maybe-fits (budget/minus room [512 10]) (str media)) "")
        ;; Do not show the first half of a qualified recommendation if the
        ;; complete claim cannot fit. Seller data and its original link remain.
        note-room (budget/minus room (if (seq rows) [320 8] [0 0]))
        notes (or (maybe-fits note-room (advice/card-notes card rows media))
                  (str "<ul><li>Полный разбор не поместился в сообщение.</li></ul>" media))
        evidence (or (maybe-fits (budget/minus note-room (budget/cost notes))
                                 (advice/card-evidence card))
                     "")
        table-room (-> room (budget/minus (budget/cost notes)) (budget/minus (budget/cost evidence)))]
    (str intro notes (fitted-tables rows table-room) link evidence)))
