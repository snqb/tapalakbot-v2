(ns tapalakbot.render-table-title
  "Keep a listing's link on the source words that distinguish it on this page."
  (:require [clojure.string :as str]
            [tapalakbot.catalog-title :as catalog]))

(defn project [card title slots]
  (if-let [{:keys [subject parts]} (catalog/parts card slots)]
    ;; Every matched slot has a complete value on this row, so it necessarily
    ;; earns a visible column position on every prefix containing the row.
    {:model subject :literals (into [] (keep #(when (nil? (:slot %)) (:text %))) parts)}
    {:title title :fields (str/split title #", " -1)}))

(defn- quantity-field? [s]
  ;; A whole catalogue value, e.g. «128 ГБ» or «память 64 ГБ».
  (re-matches #"(?:\p{L}+ )?\d+(?:[.,]\d+)? ?[\p{L}%\"]+" s))

(defn- compact-field? [s]
  (or (quantity-field? s)
      (re-matches #"\p{Lu}[\p{L}\d/-]*(?: \d[\p{L}\d-]*)?" s)))

(defn- shared-prefix [rows]
  ;; Commas alone are not proof of an attribute list. Only lift whole compact
  ;; fields at a quantity boundary, never a clause such as «но не включается».
  ;; Duplicate listings can have the same suffix, but there must be a real
  ;; comparison. No case folding, punctuation cleanup or suffix reassembly.
  (when (not (apply = (map :title rows)))
    (let [fields (map :fields rows)
          common (->> (apply map vector fields)
                      (take-while #(apply = %))
                      (mapv first))
          n (count common)]
      (when (and (pos? n) (every? #(< n (count %)) fields)
                 (every? compact-field? common))
        (let [variants (map #(nth % n) fields)]
          (when (and (every? compact-field? variants)
                     (or (quantity-field? (peek common))
                         (every? quantity-field? variants))
                     ;; A single prose verb followed by differing durations
                     ;; is not a model. A lone subject needs an identifier.
                     (or (> n 1) (re-find #"\p{L}.*\d" (first common))))
            (str/join ", " common)))))))

(defn- shared-literals [rows]
  (let [common (filterv (fn [s] (every? #(some #{s} (:literals %)) (next rows)))
                        (:literals (first rows)))]
    ;; If hoisting every common atom would empty a row's label, keep its
    ;; first source attribute in the link rather than replacing it with a number.
    (if (and (seq common) (some #(= (count common) (count (:literals %))) rows))
      (subvec common 1)
      common)))

(defn layout [rows]
  (when (next rows)
    (if-let [model (:model (first rows))]
      (when (and (every? #(= model (:model %)) (next rows))
                 (some #(seq (:literals %)) rows))
        (let [common (shared-literals rows)]
          {:shared-model? true :shared (set common)
           :caption (str model (when (seq common) (str " · У всех: " (str/join ", " common))))}))
      (when-let [prefix (shared-prefix rows)]
        {:cut (+ (count prefix) 2) :caption prefix}))))

(defn label [{:keys [title model literals]} {:keys [cut shared-model? shared]}]
  (cond
    cut (subs title cut)
    model (if-let [attrs (seq (if (seq shared) (remove shared literals) literals))]
            (str (when-not shared-model? (str model ": ")) (str/join ", " attrs))
            model)
    :else title))
