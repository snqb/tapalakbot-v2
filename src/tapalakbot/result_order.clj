(ns tapalakbot.result-order
  "Stable, source-authoritative ordering for complete result pools."
  (:require [tapalakbot.search :as search]))

(def default-mode :price-asc)
(def supported-modes #{:price-asc :price-desc :relevance :recommended})

(defn mode-label
  "Short Russian label used by result sort controls."
  [mode]
  (case mode
    :price-desc "Цена ↓"
    :recommended "По рекомендации"
    :relevance "По соответствию"
    "Цена ↑"))

(defn group-cards
  "Separate existing selector decisions without re-evaluating or dropping a card."
  [cards]
  (let [groups (group-by #(if (#{:direct "direct"} (get-in % [:decision :fit]))
                           :direct :possible)
                         cards)]
    (into [] (keep (fn [kind]
                     (when-let [items (seq (get groups kind))]
                       {:result-group kind :cards (vec items)})))
          [:direct :possible])))

 (defn- fit-rank [card]
   (let [fit (get-in card [:decision :fit])]
     (cond
       (or (= fit :direct) (= fit "direct")) 0
       (or (= fit :possible) (= fit "possible")) 1
       :else 2)))

(defn advisor-order
  "Rank accepted cards by fit and score. Stable ties follow selector input order,
   including after photo re-selection; neither price nor its availability is evidence."
  [accepted-by-id evaluated-ids]
  (sort-by (juxt fit-rank #(- (or (:rank-score %) 0)))
           (keep accepted-by-id evaluated-ids)))

(defn- display-key [mode card]
  (let [fit (fit-rank card)]
    (case mode
      :recommended [(get-in card [:recommendation :position] Long/MAX_VALUE)
                    fit (- (or (:rank-score card) 0))]
      :relevance [fit (- (or (:rank-score card) 0)) (nil? (search/card-price-kgs card))]
      (let [p (search/card-price-kgs card)]
        [fit (nil? p) (if (and p (= mode :price-desc)) (- p) (or p 0))]))))

(defn order-cards
  "Return a stable full-pool view without changing source-owned card fields.
   Recommended order uses explicit positions first. Other modes group by fit.
   Price modes place unknown KGS amounts last. Equal keys retain input order."
  [cards mode]
  (if (next cards)
    (->> cards
         (map (fn [card] [(display-key mode card) card]))
         (sort-by first)
         (mapv second))
    (vec cards)))
