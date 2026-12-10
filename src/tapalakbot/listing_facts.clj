(ns tapalakbot.listing-facts
  "Presentation-only extraction of claims explicitly present in a listing."
  (:require [clojure.string :as str]))

(defn- field [m k]
  (when (map? m)
    (or (get m k) (get m (name k)))))

(defn- text [x]
  (when (or (string? x) (number? x) (keyword? x))
    (let [s (str/trim (if (keyword? x) (name x) (str x)))]
      (when (and (not (str/blank? s))
                 (not (re-find #"(?i)<[^>]*>|https?://|www\." s)))
        s))))

(defn- excluded-label? [label]
  (boolean
   (re-matches #"(?iu)(?:price|price[_ -].*|currency|url|link|phone|telephone|contact|id|slug|code|unit|units|value|values|name|label|title|metadata|цена|стоимость|валюта|ссылка|телефон|контакт|контакты)"
               (str/trim label))))

(defn- raw-unit [m]
  (or (field m :unit) (field m :units)))

(defn- with-unit [value unit]
  (if (and unit (not (str/ends-with? (str/lower-case value)
                                       (str/lower-case unit))))
    (str value " " unit)
    value))

(defn- values-text [v qualify]
  ;; Keep an unusable leaf as nil until the consumer decides whether it is
  ;; safe to display the rest of a multi-valued parameter.
  (cond
    (map? v) (let [value (or (field v :value) (field v :values)
                             (field v :name) (field v :title) (field v :label))]
               (map #(qualify % (raw-unit v)) (values-text value qualify)))
    (sequential? v) (if (seq v) (mapcat #(values-text % qualify) v) [nil])
    :else [(text v)]))

(defn- fact-value [v unit]
  (when v (with-unit v (text unit))))

(defn- pairs-for [label value unit]
  (when-let [label (text label)]
    (when-not (excluded-label? label)
      (keep #(when-let [v (fact-value % unit)] [label v])
            (values-text value fact-value)))))

(defn- parameter-entries [params]
  (cond
    (map? params)
    (if-let [label (or (field params :label) (field params :name) (field params :title))]
      [[label (or (field params :value) (field params :values)) (raw-unit params)]]
      (map (fn [[k v]] [k v nil]) params))

    (sequential? params)
    (mapcat (fn [entry]
              (if (and (sequential? entry) (= 2 (count entry))
                       (not (coll? (first entry))))
                [[(first entry) (second entry) nil]]
                (parameter-entries entry)))
            params)
    :else []))

(def ^:private top-level-fields
  [[:year "Год"] [:mileage "Пробег"] [:engine "Двигатель"]
   [:engine_volume "Объём двигателя"] [:engine-volume "Объём двигателя"]
   [:gearbox "Коробка передач"] [:transmission "Трансмиссия"]
   [:fuel "Топливо"] [:fuel_type "Тип топлива"] [:fuel-type "Тип топлива"]
   [:body_type "Тип кузова"] [:body-type "Тип кузова"]
   [:drive "Привод"] [:color "Цвет"] [:colour "Цвет"]
   [:brand "Марка"] [:model "Модель"] [:condition "Состояние"]])

(defn- description-lines [card]
  (let [desc (or (field card :desc) (field card :description))]
    (if (string? desc) (str/split-lines desc) [])))

(defn- clean-line [line]
  (some-> line str/trim (str/replace #"^[\s*•\-–—]+" "") text))

(defn- description-pair [line]
  (when-let [s (clean-line line)]
    (when-let [[_ label value] (re-matches #"([^:：]{1,80})[:：]\s*(.+)" s)]
      (first (pairs-for label value nil)))))

(defn- distinct-pairs [pairs]
  (:result
   (reduce (fn [{:keys [seen] :as acc} [label value :as pair]]
             (let [key [(str/lower-case label) (str/lower-case value)]]
               (if (contains? seen key)
                 acc
                 (-> acc (update :seen conj key) (update :result conj pair)))))
           {:seen #{} :result []} pairs)))

(defn characteristics
  "Return distinct [label value] source claims, prioritizing params, then fields, then description."
  [card]
  (distinct-pairs
   (concat (mapcat #(apply pairs-for %) (parameter-entries (field card :params)))
           (mapcat (fn [[k label]] (pairs-for label (field card k) nil)) top-level-fields)
           (keep description-pair (description-lines card)))))

(defn- phone-only? [s]
  (and (re-matches #"[+()\d\s.\-/]+" s)
       (>= (count (re-seq #"\d" s)) 7)))

(defn description-points
  "Return untruncated source description sentences and non-key/value lines."
  [card]
  (->> (description-lines card)
       (keep clean-line)
       (remove #(re-matches #"[^:：]{1,80}[:：]\s*.+" %))
       (mapcat #(str/split % #"(?<=[.!?])\s+(?=\p{L})"))
       (keep text)
       (remove phone-only?)
       distinct
       vec))

;; These are whole parameter names, never substrings of a title, another
;; label or a value. In particular, storage capacity does not establish SSD.
(def ^:private comparison-aliases
  {"ОЗУ" ["RAM" "Оперативная память" "Объём оперативной памяти" "Оператива"
          "Оперативная память ОЗУ, RAM (ГБ)" "ОЗУ (ГБ)"]
   "Процессор" ["CPU" "Проц"]
   "Видеокарта" ["GPU" "Графический процессор"]
   "Накопитель" ["Объём накопителя" "Ёмкость накопителя" "Storage"]
   "SSD" ["Объём SSD" "Ёмкость SSD"]
   "Диагональ" ["Диагональ экрана" "Диагональ (дюйм)"]
   "Год" ["Год выпуска" "Year"]
   "Пробег" ["Пробег (км.)" "Пробег (км)" "Mileage"]
   "Объём двигателя" ["Литраж" "Engine volume"]
   "Коробка передач" ["КПП" "Коробка" "Трансмиссия" "Gearbox" "Transmission"]
   "Привод" ["Тип привода"]
   "Топливо" ["Тип топлива"]
   "Кузов" ["Тип кузова"]})

(defn- label-key [s]
  (-> s str/trim str/lower-case (str/replace "ё" "е") (str/replace #"\p{Zs}+" " ")))

(def ^:private canonical-by-key
  (into {} (for [[canonical aliases] comparison-aliases
                 label (cons canonical aliases)]
             [(label-key label) canonical])))

;; Only these exact source labels carry a unit not always present in the
;; value. A bare «Объем двигателя: 2.4» must stay unitless.
(def ^:private source-label-units
  {"оперативная память озу, ram (гб)" "ГБ" "озу (гб)" "ГБ"
   "пробег (км.)" "км" "пробег (км)" "км" "диагональ (дюйм)" "″"})

(defn- comparison-name [s]
  (when (and (string? s) (<= (count s) 64)
             (not (re-find #"[\p{Cc}\p{Cf}]" s)))
    (let [key (label-key s)]
      (when (and (re-matches #"\p{L}[\p{L}\p{M}\d &/%.,()‐‑–-]*" key)
                 (not (re-find #"(?iuU)www\.|\b\d+(?:[.,]\d+)?\s*(?:гб|тб|мб|gb|tb|mb|км|кг|сом)\b" key))
                 (not (re-find #"(?iuU)\b(?:цен[аы]|стоимость|валюта|ссылка|телефон|номер телефона|контакты?|адрес|price|currency|url|link|phone|telephone|contact|email|id|slug|code|metadata)\b" key))
                 (not (excluded-label? key)))
        (get canonical-by-key key key)))))

(defn comparison-fields
  "Normalize a display-only request to at most four distinct ordered field names.
   Unknown names can only match an exact source label; they are not display copy."
  [fields]
  (if (sequential? fields)
    (into [] (comp (keep comparison-name) (distinct) (take 4)) fields)
    []))

(defn- safe-value? [s]
  (and s (<= (count s) 72)
       (not (re-find #"(?iu)[\p{Cc}\p{Cf}]|[a-z][\w+.-]*://|www\.|\S+@\S+|\+996[\s(-]*\d" s))))

(defn- comparison-value [v raw-unit]
  (let [unit (text raw-unit)]
    (when (and (safe-value? v) (or (nil? raw-unit) (safe-value? unit)))
      (with-unit v unit))))

(defn- labeled-value [label v]
  ;; If the value already spells a unit, preserve it as is. Range endpoints
  ;; and bounds can inherit a unit only from their own source label.
  (if-let [unit (and v (get source-label-units (label-key label)))]
    (if (and (re-find #"\d" v)
             (re-matches #"(?iuU)(?:(?:от|до|свыше|менее|более|и выше)|[\d\s.,+<>–—-])+" v))
      (str v (when-not (= unit "″") " ") unit)
      v)
    v))

(defn- join-complete [values]
  ;; Stop as soon as the complete field can no longer fit. Never truncate
  ;; a list of sizes or discard only the unsafe value and present the rest.
  (reduce (fn [s v]
            (if (and v (<= (+ (count s) (if s 2 0) (count v)) 72))
              (if s (str s ", " v) v)
              (reduced nil)))
          nil (distinct values)))

(defn- parameter-slot [name entries]
  (let [label (if (contains? comparison-aliases name) name (text (ffirst entries)))
        values (mapcat (fn [[label raw unit]]
                         (map #(labeled-value label (comparison-value % unit))
                              (values-text raw comparison-value)))
                       entries)]
    (when-let [complete (join-complete values)]
      {:label label :value complete})))

(defn- source-slots [params wanted]
  (let [grouped (reduce (fn [m [label raw unit]]
                          (let [label (if (keyword? label) (name label) label)]
                            (if-let [field-name (wanted (comparison-name label))]
                              (update m field-name (fnil conj []) [label raw unit])
                              m)))
                        {} (parameter-entries params))]
    (reduce-kv (fn [m field-name entries]
                 (if-let [slot (parameter-slot field-name entries)]
                   (assoc m field-name slot) m))
               {} grouped)))

(defn- resolved-slots [card fields]
  (let [wanted (set fields)
        detail (when-let [params (field card :comparison-params)]
                 (source-slots params wanted))
        missing (reduce disj wanted (keys detail))
        feed (when (seq missing) (source-slots (field card :params) missing))]
    (mapv #(or (get detail %) (get feed %)) fields)))

(defn comparison-slots
  "Return one ordered source-backed slot per normalized field. Missing known
   fields retain their canonical label; unverified names never become copy."
  [card fields]
  (mapv (fn [field slot]
          (or slot {:label (when (contains? comparison-aliases field) field)
                    :value nil}))
        fields (resolved-slots card fields)))

(defn missing-comparison-fields?
  "Does this card lack a complete displayable parameter for any planned field?"
  [card fields]
  (boolean (and (seq fields) (some nil? (resolved-slots card fields)))))

(defn comparison-brief
  "Return ordered whole facts from this card's params, never its prose. Only
   the primary known field gets a missing marker, in server-owned language."
  [card fields]
  (when (seq fields)
    (let [slots (resolved-slots card fields)
          primary (first fields)
          entries (map-indexed (fn [index slot]
                                 (cond
                                   slot (str (:label slot) ": " (:value slot))
                                   (and (zero? index) (contains? comparison-aliases primary))
                                   (str primary ": нет данных в параметрах")))
                               slots)]
      (when-let [present (seq (keep identity entries))]
        (str/join " · " present)))))
