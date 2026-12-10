(ns tapalakbot.catalog-title
  "Conservative, presentation-only projection of structured listing titles."
  (:require [clojure.string :as str]
            [tapalakbot.listing-facts :as facts]))

(def ^:private fact-fields
  ["модель" "марка"])

(def ^:private top-level-keys
  [["model" :model] ["brand" :brand]])

(defn- key-value [m k]
  (or (get m k) (get m (name k))))

(defn- scalar [x]
  (when (or (string? x) (number? x))
    (let [s (str x)]
      (when (and (not (str/blank? s)) (= s (str/trim s))
                 (not (re-find #"[<>\p{Cc}\p{Cf}]" s)))
        s))))

(defn- source-values [card]
  (mapv (fn [slot [s k]]
          (or (:value slot) (scalar (or (get card s) (get card k)))))
        (facts/comparison-slots card fact-fields) top-level-keys))

(defn- same? [a b]
  (and (string? a) (string? b) (= (str/lower-case a) (str/lower-case b))))

(defn- subject? [subject model brand]
  (and (scalar model)
       (re-matches #"[\p{L}\p{M}\d]+(?:[ -][\p{L}\p{M}\d]+)*" subject)
       (let [suffix (str " " model)]
         (and (> (count subject) (count suffix))
              (same? suffix (subs subject (- (count subject) (count suffix))))
              (let [prefix (subs subject 0 (- (count subject) (count suffix)))]
                (if brand (same? prefix brand)
                    (boolean (re-matches #"[\p{L}\p{M}\d-]+" prefix))))))))

;; These are title grammar, not inferred facts. All unrepresented atoms remain
;; literal; slot matching below additionally requires the correct field type.
(defn- atom-kind [s]
  (cond
    (re-matches #"\d{4} г\." s) 0
    (re-matches #"\d+(?:[.,]\d+)? л" s) 1
    (re-matches #"(?iu)(?:Автомат|Механика|Вариатор|Робот)" s) 2
    (re-matches #"(?iu)(?:Бензин|Газ|Дизель|Гибрид|Электро|Газ-бензин \(ГБО\))" s) 3
    (re-matches #"(?iu)(?:Седан|Универсал|Хэтчбек|Внедорожник|Кроссовер|Купе|Минивэн|Пикап|Лифтбек|Кабриолет|Фургон)" s) 4
    :else nil))

(def ^:private kind-fields
  ["Год" "Объём двигателя" "Коробка передач" "Топливо" "Кузов"])

(defn- equivalent? [kind atom value]
  (when (and (scalar value) (not (str/includes? value ", ")))
    (case kind
      0 (or (same? atom value)
            (same? atom (str value " г.")))
      ;; A unitless engine value is not evidence of litres.
      1 (same? atom value)
      (same? atom value))))

(defn- slot-index [slots kind atom]
  (first
   (keep-indexed
    (fn [i slot]
      (when (and (= (nth kind-fields kind) (:label slot))
                 (equivalent? kind atom (:value slot)))
        i))
    slots)))

(defn parts
  "Project a generated car title into its exact heading and whole atoms.
   Slots are ordered comparison-slots; nil means render the original title."
  [card slots]
  (let [title (key-value card :title)]
    (when (scalar title)
      (when-let [[_ subject body] (re-matches #"([^:]+): (.+)" title)]
        (let [atoms (str/split body #", " -1)
              kinds (mapv atom-kind atoms)]
          (when (and (every? some? kinds)
                     (apply < (cons -1 kinds)))
            (let [[model brand] (source-values card)]
              (when (and (scalar model) (or (nil? brand) (scalar brand))
                         (subject? subject model brand))
                {:subject subject
                 :parts (mapv (fn [atom kind]
                                {:text atom :slot (slot-index slots kind atom)})
                              atoms kinds)}))))))))
