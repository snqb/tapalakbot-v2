(ns tapalakbot.render-advice
  "Render advice and photo observations separately from original seller facts."
  (:require [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [tapalakbot.listing-facts :as facts]))

(defn excerpt
  "Display-only excerpt; never split a surrogate pair."
  [value limit]
  (let [^String s (str/trim (str value))]
    (if (<= (.length s) limit)
      s
      (let [end (dec limit)
            end (if (Character/isHighSurrogate (.charAt s (dec end))) (dec end) end)]
        (str (str/trimr (subs s 0 end)) "…")))))

(defn- item [label value]
  (str "<li><b>" label ":</b> " (tg/escape-html value) "</li>"))

(def ^:private risk-text
  {:missing ["Уточнить" "Продавец указал не все запрошенные характеристики."]
   :suspicious ["До оплаты" "Осмотрите товар и проверьте его в работе."]
   :price_conflict ["Цена" "Сумма или валюта в описании не совпадает с ценой объявления."]
   :incompatible ["Ограничение" "Описание противоречит запросу."]})

(def ^:private selector-boilerplate
  #{"Состояние в источнике не указано."
    "В источнике недостаточно данных для проверки соответствия."
    "Важные характеристики или вариант не подтверждены."
    "Материальная деталь запроса отсутствует в описании."
    "В источнике есть конкретный сигнал риска; проверьте объявление до покупки."
    "Текущая цена или валюта в описании противоречит данным объявления."
    "Источник содержит явное противоречие запросу."})

(defn- risk-items [{:keys [decision]}]
  (let [specific (remove #(or (str/blank? %) (selector-boilerplate %)) (:warnings decision))
        damaged? (= "damaged" (some-> decision :condition name))
        caution (get risk-text (some-> decision :risk keyword))]
    (concat (when damaged? [(item "Состояние" "Есть признаки повреждения или неисправности.")])
            (map #(item "Обратите внимание" %) (distinct specific))
            (when (and caution (empty? specific)) [(apply item caution)]))))

(defn- seller-item [card rows]
  (let [[point next-point] (remove #(= (str/trim (str (:title card))) %)
                                   (facts/description-points card))
        two-points? (and point next-point (empty? rows)
                         (empty? (get-in card [:recommendation :checks])) (empty? (:research-sources card))
                         (<= (+ (count point) (count next-point)) 240))]
    (cond
      two-points? (item "Продавец" (str point (if (re-find #"[.!?…:;]$" point) " " ". ") next-point))
      point (item "Продавец" (excerpt point 180))
      (seq rows) (let [[k v] (first rows)] (item "В объявлении" (excerpt (str k ": " v) 180)))
      :else "<li>Продавец не указал подробностей.</li>")))

(defn- photo-details [{:keys [status observations limitations]}]
  (when (and (= :ok status) (seq observations))
    (str "<details><summary>Что видно на фото</summary><ul>"
         (apply str (map (fn [{:keys [text confidence]}]
                           (str "<li>" (when (= :uncertain confidence) "Предположительно: ")
                                (tg/escape-html text) "</li>")) observations))
         "</ul>"
         (when (seq limitations)
           (str "<p>" (tg/escape-html (str/join " " limitations)) "</p>"))
         "</details>")))

(defn- citations [sources]
  (when (seq sources)
    (str "<details><summary>Источники рекомендации</summary>"
         (apply str (for [{:keys [title url quote]} sources]
                      (str "<blockquote>" (tg/escape-html quote) "</blockquote>"
                           "<p><a href=\"" (tg/escape-html url) "\">"
                           (tg/escape-html title) "</a></p>")))
         "</details>")))

(defn card-evidence [{:keys [recommendation visual-evidence research-sources]}]
  (str (when recommendation (citations research-sources)) (photo-details visual-evidence)))

(defn card-notes
  "Keep each approved reason and check whole, including its attribution and unknowns."
  ([card] (str (card-notes card (facts/characteristics card) "") (card-evidence card)))
  ([{:keys [recommendation] :as card} rows media]
   (str "<ul>"
        (if-let [reason (:reason recommendation)]
          (item "Почему в списке" reason)
          (seller-item card rows))
        (apply str (risk-items card))
        "</ul>" media
        (when-let [checks (seq (distinct (:checks recommendation)))]
          (str "<p><b>Перед покупкой</b></p><ul>"
               (apply str (map #(str "<li>" (tg/escape-html %) "</li>") checks)) "</ul>")))))
