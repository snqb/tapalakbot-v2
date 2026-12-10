(ns tapalakbot.catalog-title-test
  (:require [clojure.test :refer [deftest is testing]]
            [tapalakbot.catalog-title :as title]
            [tapalakbot.listing-facts :as facts]))

(defn- param [name value] {"name" name "value" value})

(def ^:private card
  {:title "Toyota Camry: 2003 г., 2.4 л, Автомат, Бензин, Седан"
   :params []
   :comparison-params [(param "Модель" "Camry")
                       (param "Год" "2003")
                       (param "Объем двигателя" "2.4")
                       (param "Коробка передач" "Автомат")
                       (param "Топливо" "Бензин, Газ")
                       (param "Кузов" "Седан")]})

(defn- slots [card fields]
  (facts/comparison-slots card (facts/comparison-fields fields)))

(deftest generated-title-keeps-whole-unmatched-atoms
  (is (= {:subject "Toyota Camry"
          :parts [{:text "2003 г." :slot 1}
                  {:text "2.4 л" :slot nil}
                  {:text "Автомат" :slot 2}
                  {:text "Бензин" :slot nil}
                  {:text "Седан" :slot nil}]}
         (title/parts card (slots card ["Пробег" "Год" "Коробка передач"])))))

(deftest catalog-gas-petrol-is-one-literal-atom
  (let [c (assoc card :title "Toyota Camry: 2003 г., 2.4 л, Автомат, Газ-бензин (ГБО), Седан")
        p (:parts (title/parts c (slots c ["Год" "Коробка передач" "Топливо"])))]
    (is (= ["2003 г." "2.4 л" "Автомат" "Газ-бензин (ГБО)" "Седан"]
           (mapv :text p)))
    (is (= [0 nil 1 nil nil] (mapv :slot p)))))

(deftest only-whole-typed-slots-can-own-title-parts
  (let [s [{:label "Пробег" :value "2003"}
           {:label "Объём двигателя" :value "2.4"}
           {:label "Год" :value "2004"}
           {:label "Коробка передач" :value "Механика"}
           {:label "Топливо" :value "Бензин, Газ"}
           {:label "Кузов" :value "Седан"}]
        parts (:parts (title/parts card s))]
    (is (= [nil nil nil nil 5] (mapv :slot parts)))
    (is (= 1 (get-in (title/parts card (assoc-in s [1 :value] "2.4 л"))
                     [:parts 1 :slot])))))

(deftest identity-and-structure-fail-closed
  (let [s (slots card ["Год" "Коробка передач"])]
    (doseq [bad ["" "Toyota Camry" "Toyota Camry: "
                 "Toyota Camry: 2003 г., Автомат, хороший автомобиль"
                 "Toyota Camry: 2003 г., Автомат!"
                 "Toyota Camry: 2003 г.,, Автомат"
                 "Toyota Camry: 2003 г., Автомат, 2004 г."
                 "Toyota Camry: 2003 г., <b>Автомат</b>"
                 "Honda Accord: 2003 г., Автомат"]]
      (is (nil? (title/parts (assoc card :title bad) s)) bad))
    (is (nil? (title/parts (assoc card :comparison-params []) s)))
    (is (nil? (title/parts (update card :comparison-params conj (param "Марка" "Honda")) s)))
    (is (nil? (title/parts (assoc card :title "Toyota Camry Sport: 2003 г., Автомат") s)))))

(deftest source-precedence-and-partial-data
  (testing "detail model wins over a conflicting feed; missing detail falls back to feed"
    (let [base (assoc card :params [(param "Модель" "Accord") (param "Год" "2000")])]
      (is (= "Toyota Camry" (:subject (title/parts base (slots base ["Год"])))))
      (is (nil? (title/parts (assoc base :comparison-params []) [])))
      (is (= "Toyota Camry" (:subject (title/parts (assoc base :params [(param "Модель" "Camry")]
                                                              :comparison-params []) []))))))
  (testing "missing comparison fields leave title atoms intact"
    (let [partial (assoc card :comparison-params [(param "Модель" "Camry")])]
      (is (= [nil nil nil nil nil]
             (mapv :slot (:parts (title/parts partial (slots partial ["Год" "Коробка передач"]))))))))
  (testing "top-level normalized identity is accepted"
    (is (= "Toyota Camry" (:subject (title/parts (assoc card :comparison-params [] :model "Camry") []))))))
