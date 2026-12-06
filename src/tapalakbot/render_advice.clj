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

(defn- short-fact [card]
  ;; A single value of a multi-valued characteristic could be misleading.
  ;; Use only an entire short field, not a clipped seller or advisor sentence.
  (let [rows (facts/characteristics (dissoc card :condition :desc :description))
        counts (frequencies (map first rows))]
    (some (fn [[label value]]
            (when (and (= 1 (counts label))
                       (<= (+ (count label) 2 (count value)) 55))
              (str label ": " value)))
          rows)))

(defn- seller-note [{:keys [desc title] :as card}]
  (when (and (string? desc) (<= (count desc) 55))
    (let [s (str/trim desc)]
      (when (and (not= s title) (= [s] (facts/description-points card)))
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
        ;; Free-form source conditions can themselves qualify a warning (e.g.
        ;; «не включается»). Preserve them whole, even next to a selector label.
        safety (cond
                 (or (= typed "damaged") (= raw damage)) damage
                 (= state unknown) unknown
                 (and raw (not (some #{raw} (vals conditions)))) raw)
        risk (some-> (:risk decision) name)
        caution (case risk
                  "suspicious" "Проверить до оплаты"
                  "price_conflict" "Цена или валюта расходится с описанием"
                  "incompatible" "Не соответствует запросу"
                  nil)
        uncertain? (or (= "possible" (some-> (:fit decision) name))
                       (= risk "missing")
                       (#{"weak" "missing"} (some-> (:evidence decision) name)))
        warnings (keep identity [safety caution (when uncertain? "Соответствие не подтверждено")])]
    (if (seq warnings)
      (str/join " · " warnings)
      (or (short-fact card)
          (seller-note card)
          (when (and state (not (str/includes? (str/lower-case (str title))
                                                (str/lower-case state))))
            state)))))
