(ns tapalakbot.render-advice
  "Short source facts and closed selector labels for comparing original listings."
  (:require [clojure.string :as str]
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

(def ^:private conditions
  {"new" "Новое" "used" "Б/у" "refurbished" "Восстановлено"
   "damaged" "Есть повреждение или неисправность" "unknown" "Состояние не указано"})

(defn- source-condition [value]
  (when (or (keyword? value) (string? value))
    (let [s (str/trim (name value))]
      (when-not (str/blank? s) (get conditions (str/lower-case s) s)))))

(defn- short-fact [card title-fields]
  ;; A single value of a multi-valued characteristic could be misleading.
  ;; Use only an entire short field, not a clipped seller or advisor sentence.
  (let [;; Brand/model are identity fields, not descriptions of accessories
        ;; or faults. An entire matching title slot already identifies them.
        source (reduce (fn [c k]
                         (if (some-> (get c k) str str/lower-case title-fields)
                           (dissoc c k) c))
                       (dissoc card :condition :desc :description)
                       [:brand :model "brand" "model"])
        rows (facts/characteristics source)
        counts (frequencies (map first rows))]
    (some (fn [[label value]]
            (when (and (= 1 (counts label))
                       (<= (+ (count label) 2 (count value)) 55)
                       ;; Match the label as well: «128 ГБ» alone does not say
                       ;; whether it describes the device or a bundled card.
                       (not-any? title-fields
                                 (map #(str/lower-case (str label % value)) [" " ": " " - "])))
              (str label ": " value)))
          rows)))

(defn- seller-note [{:keys [desc title] :as card} title-fields]
  (when (and (string? desc) (<= (count desc) 55))
    (let [s (str/trim desc)]
      (when (and (not= s title) (not (title-fields (str/lower-case s)))
                 (= [s] (facts/description-points card)))
        (str "Продавец: " s)))))

(defn nuance
  "One comparison note. Safety and uncertainty take precedence over a positive
   condition or feature; unrelated generated recommendations are never excerpts."
  [{:keys [condition decision title] :as card}]
  (let [raw (source-condition condition)
        typed (some-> (:condition decision) name)
        state (or raw (conditions typed))
        damage (conditions "damaged")
        unknown (conditions "unknown")
        ;; A source condition can qualify the selector's warning. Keep both:
        ;; «не включается после зарядки» is not interchangeable with «дефект».
        free-condition (when (and raw (not (some #{raw} (vals conditions)))) raw)
        damaged? (or (= typed "damaged") (= raw damage))
        unknown? (or (= typed "unknown") (= raw unknown))
        risk (some-> (:risk decision) name)
        caution (case risk
                  "suspicious" "Проверить до оплаты"
                  "price_conflict" "Цена или валюта расходится с описанием"
                  "incompatible" "Не соответствует запросу"
                  nil)
        uncertain? (or (= "possible" (some-> (:fit decision) name))
                       (= risk "missing")
                       (#{"weak" "missing"} (some-> (:evidence decision) name)))
        warnings (keep identity [free-condition (when damaged? damage) (when unknown? unknown)
                                 caution (when uncertain? "Неясно, подойдёт ли")])]
    (if (seq warnings)
      (str/join " · " warnings)
      (let [title-fields (into #{} (map #(-> % str/trim str/lower-case))
                               (str/split (str title) #","))]
        (or (short-fact card title-fields)
            (seller-note card title-fields)
            ;; Never restate «Новое» as an unqualified positive after a seller's
            ;; «почти новое» or «не новое». This rule does not suppress warnings.
            (when (and state (not (str/includes? (str/lower-case (str title))
                                                (str/lower-case state))))
              state))))))
