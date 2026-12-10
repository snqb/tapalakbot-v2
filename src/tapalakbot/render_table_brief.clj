(ns tapalakbot.render-table-brief
  "The middle cell of a native results table. Its field key belongs to the
   delivered prefix, never to a hidden row or an unverified requested label."
  (:require [clojure.string :as str]
            [tapalakbot.listing-facts :as facts]
            [tapalakbot.render-advice :as advice]))

(defn project [card fields]
  (if (seq fields)
    (let [slots (facts/comparison-slots card fields)]
      {:slots slots :has-values? (boolean (some :value slots)) :guidance (advice/guidance card true)})
    {:note (advice/nuance card [])}))

(defn- column [rows i]
  (let [slot #(nth (:slots %) i)
        ;; Keep a known missing primary. Secondary fields earn a position
        ;; only once a row actually supplies the value on this page.
        [from label] (first (keep-indexed (fn [n row]
                                           (let [{:keys [label value]} (slot row)]
                                             (when (and label (or (zero? i) value))
                                               [(inc n) label])))
                                         rows))]
    (when from
      {:index i :from from :label label
       :first-hole (first (keep-indexed #(when-not (:value (slot %2)) (inc %1)) rows))})))

(defn layout-by-count
  "Index the first evidence and hole per field once; resolve any candidate
   prefix without copying or rescanning its rows. A shared fit warning is
   justified by the rows' actual decisions, not by the message label alone."
  [rows group]
  (let [cols (into [] (keep #(column rows %)) (range (count (:slots (first rows)))))
        uncertain (if (= group :possible) (count (take-while #(get-in % [:guidance :fit]) rows)) 0)
        unknown? #(get-in % [:guidance :unknown])
        all-unknown (count (take-while unknown? rows))
        repeated-at (second (keep-indexed #(when (unknown? %2) (inc %1)) rows))]
    (fn [n]
      (let [visible (filterv #(<= (:from %) n) cols)]
        {:indices (mapv :index visible)
         :heading (if (seq visible) (str/join " · " (map :label visible)) "Кратко")
         :condition-key (when (and repeated-at (<= repeated-at n))
                          (if (<= n all-unknown) :all :marked))
         :holes? (some #(when-let [k (:first-hole %)] (<= k n)) visible)
         :shared-fit? (<= 2 n uncertain)}))))

(defn- literal [s]
  ;; Punctuation inside a source value must not look like another slot.
  (cond (nil? s) "—"
        (or (= "—" s) (str/includes? s "·")) (str "«" s "»")
        :else s))

(defn text [{:keys [slots has-values? guidance note]} {:keys [indices] :as layout}]
  (let [lead (if guidance (advice/note-lead guidance (or has-values? (:label (first slots))) layout) note)
        values (when (seq indices)
                 (if has-values?
                   (str/join " · " (map #(literal (:value (nth slots %))) indices))
                   "—"))]
    (cond (and lead values) (str lead "; " values)
          lead lead
          values values
          :else "—")))
