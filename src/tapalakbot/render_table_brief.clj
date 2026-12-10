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
        first-slot (slot (first rows))
        ;; A label without a value can be a known but unattested primary.
        common? (and (string? (:label first-slot))
                     (not (str/blank? (:label first-slot)))
                     (string? (:value first-slot))
                     (not (str/blank? (:value first-slot))))
        ;; Keep a known missing primary. Secondary fields earn a position
        ;; only once a row actually supplies the value on this page.
        [from label] (first (keep-indexed (fn [n row]
                                           (let [{:keys [label value]} (slot row)]
                                             (when (and label (or (zero? i) value))
                                               [(inc n) label])))
                                         rows))]
    (when from
      {:index i :from from :label label
       :common (when common? (select-keys first-slot [:label :value]))
       :first-difference (when common?
                           (first (keep-indexed
                                   (fn [n row]
                                     (let [{:keys [label value]} (slot row)]
                                       (when (or (not= label (:label first-slot))
                                                 (not= value (:value first-slot)))
                                         (inc n))))
                                   rows)))
       :first-hole (first (keep-indexed #(when-not (:value (slot %2)) (inc %1)) rows))})))

(defn layout-by-count
  "Index field evidence, holes and first divergence once, then resolve each
   delivered prefix without rescanning its rows. Common fields require at
   least two complete, identically labeled and valued slots."
  [rows group]
  (let [cols (into [] (keep #(column rows %)) (range (count (:slots (first rows)))))
        uncertain (if (= group :possible) (count (take-while #(get-in % [:guidance :fit]) rows)) 0)
        unknown? #(get-in % [:guidance :unknown])
        all-unknown (count (take-while unknown? rows))
        repeated-at (second (keep-indexed #(when (unknown? %2) (inc %1)) rows))]
    (fn [n]
      (let [visible (filterv #(<= (:from %) n) cols)
            common? #(and (<= 2 n) (:common %)
                          (or (nil? (:first-difference %))
                              (< n (:first-difference %))))
            common (filterv common? visible)
            varying (filterv (complement common?) visible)]
        {:common-fields (mapv :common common)
         :indices (mapv :index varying)
         :heading (cond (seq varying) (str/join " · " (map :label varying))
                        (seq common) nil
                        :else "Кратко")
         :condition-key (when (and repeated-at (<= repeated-at n))
                          (if (<= n all-unknown) :all :marked))
         :holes? (some #(when-let [k (:first-hole %)] (<= k n)) varying)
         :shared-fit? (<= 2 n uncertain)}))))

(defn display-value [s]
  ;; Punctuation inside a source value must not look like another slot.
  (cond (nil? s) "—"
        (or (= "—" s) (str/includes? s "·")) (str "«" s "»")
        :else s))

(defn text [{:keys [slots has-values? guidance note]} {:keys [indices] :as layout}]
  (let [lead (if guidance (advice/note-lead guidance (or has-values? (:label (first slots))) layout) note)
        values (when (seq indices)
                 (if has-values?
                   (str/join " · " (map #(display-value (:value (nth slots %))) indices))
                   "—"))]
    (cond (and lead values) (str lead "; " values)
          lead lead
          values values
          (seq (:common-fields layout)) nil
          :else "—")))
