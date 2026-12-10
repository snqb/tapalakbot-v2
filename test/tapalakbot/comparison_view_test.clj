(ns tapalakbot.comparison-view-test
  (:require [clojure.test :refer [deftest is]]
            [tapalakbot.comparison-view :as comparison]
            [tapalakbot.lalafo-params :as details]))

(deftest hydrate-only-missing-values-after-selection
  (let [cards [{:id 10 :decision {:fit :direct} :params {"RAM" "8 ГБ"}}
               {:id 11 :decision {:fit :direct} :params {"Цвет" "серый"}}
               {:id 12 :decision {:fit :direct}}
               {:id 13 :decision {:fit :possible}}
               {:id 14 :decision {:fit :possible}}]
        known {"14" []} ;; Successful detail lookup with no parameters, not a retry.
        extra [{"name" "RAM" "value" "16 ГБ"}]
        fetches (atom [])]
    (with-redefs [details/fetch-params (fn [ids _]
                                        (swap! fetches conj (vec ids))
                                        {:params-by-id {"11" extra "13" []}
                                         :failed-ids ["12"] :skipped-ids []})]
      (let [view (comparison/prepare cards ["ОЗУ"] known)]
        (is (= [["11" "13" "12"]] @fetches))
        (is (= cards (mapv #(dissoc % :comparison-params) (:cards view))))
        (is (= [nil extra nil [] []] (mapv :comparison-params (:cards view))))
        (is (= {"11" extra "13" [] "14" []} (:params-by-id view))))
      (is (= cards (:cards (comparison/prepare cards [] nil))))
      (is (= 1 (count @fetches))))))
