(ns tapalakbot.result-pages
  "Pure, capacity-bounded pages shared by initial delivery and cached navigation."
  (:require [clojure.string :as str]
            [tapalakbot.render :as render]))

(defn- legacy-prefix [cards context]
  (loop [n 0 rows [] row-bytes 0 content nil]
    (if (= n (count cards))
      {:cards cards :content content}
      (let [card (nth cards n)
            number (or (:result-index card) (+ (or (:group-start context) 1) n))
            row (str "<b>" number ".</b> " (render/render-card card))
            bytes (+ row-bytes (alength (.getBytes ^String row "UTF-8")) (if (pos? n) 2 0))
            start (or (:result-index (first cards)) (:group-start context) 1)
            header (when (:result-group context) (render/result-header start number context))
            size (+ bytes (if header (+ 2 (alength (.getBytes ^String header "UTF-8"))) 0))]
        (if (<= size 4096)
          (let [rows (conj rows row)]
            (recur (inc n) rows bytes
                   (str (when header (str header "\n\n")) (str/join "\n\n" rows))))
          (if (zero? n)
            (throw (ex-info "Listing exceeds legacy message capacity" {}))
            {:cards (subvec cards 0 n) :content content}))))))

(defn page
  "Return one intact maximal prefix, its exact content and the next offset."
  [ordered-cards representation context offset]
  (let [cards (subvec (vec ordered-cards) offset)
        fitted (cond
                 (= representation :rich)
                 (let [shown (render/result-page cards context)]
                   {:cards shown :content (render/render-results-rich shown context)})

                 (seq cards) (legacy-prefix cards context)

                 :else {:cards [] :content "Подходящих вариантов не подтверждено."})]
    (assoc fitted :offset offset :next-offset (+ offset (count (:cards fitted)))
           :representation representation)))
