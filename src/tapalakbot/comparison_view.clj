(ns tapalakbot.comparison-view
  "Supplement the brief column after selection, without changing the evidence used for admission."
  (:require [clojure.tools.logging :as log]
            [tapalakbot.lalafo-params :as details]
            [tapalakbot.listing-facts :as facts]
            [tapalakbot.result-order :as order]))

(defn- lookup-order [cards]
  ;; A slow source must not spend the whole time allowance on just one Telegram message.
  (let [[a b] (map :cards (order/group-cards cards))]
    (if (nil? b) a
        (concat (interleave a b) (drop (count b) a) (drop (count a) b)))))

(defn prepare [cards fields known]
  (if-not (and (seq cards) (seq fields))
    {:cards cards :params-by-id known}
    (let [missing (into [] (comp (remove #(contains? known (str (:id %))))
                                 (filter #(facts/missing-comparison-fields? % fields))) cards)
          ids (map (comp str :id) (lookup-order missing))
          {:keys [params-by-id failed-ids skipped-ids]} (when (seq ids) (details/fetch-params ids fields))
          lookup (if (seq params-by-id) (merge known params-by-id) known)]
      (when (or (seq failed-ids) (seq skipped-ids))
        (log/info :partial-comparison-params :failed (count failed-ids) :skipped (count skipped-ids)))
      {:params-by-id lookup
       :cards (if (seq lookup)
                (mapv (fn [card]
                        (if-let [entry (find lookup (str (:id card)))]
                          (assoc card :comparison-params (val entry)) card)) cards)
                cards)})))
