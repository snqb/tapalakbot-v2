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

(defn- unit-text [m]
  (or (text (field m :unit)) (text (field m :units))))

(defn- with-unit [value unit]
  (if (and unit (not (str/ends-with? (str/lower-case value)
                                       (str/lower-case unit))))
    (str value " " unit)
    value))

(declare values-text)

(defn- values-text [v]
  (cond
    (map? v) (let [value (or (field v :value) (field v :values)
                             (field v :name) (field v :title) (field v :label))
                   unit (unit-text v)]
               (map #(with-unit % unit) (values-text value)))
    (sequential? v) (mapcat values-text v)
    :else (if-let [s (text v)] [s] [])))

(defn- pairs-for [label value unit]
  (when-let [label (text label)]
    (when-not (excluded-label? label)
      (for [v (values-text value)] [label (with-unit v unit)]))))

(defn- parameter-pairs [params]
  (cond
    (map? params)
    (if-let [label (or (field params :label) (field params :name) (field params :title))]
      (pairs-for label (or (field params :value) (field params :values)) (unit-text params))
      (mapcat (fn [[k v]] (pairs-for k v nil)) params))

    (sequential? params)
    (mapcat (fn [entry]
              (if (and (sequential? entry) (= 2 (count entry))
                       (not (coll? (first entry))))
                (pairs-for (first entry) (second entry) nil)
                (parameter-pairs entry)))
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
   (concat (parameter-pairs (field card :params))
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
